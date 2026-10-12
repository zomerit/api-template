/**
 * The access plugin (RFC 0112) — the only supported way for a generated app to decide who may do
 * what. Declare the vocabulary in `src/access.json`, guard routes with `x-access` in the feature's
 * openapi.yaml, and use these inside handlers:
 *
 *   requireAccess(req, action, resource)   throws a 403 unless allowed
 *   can(req, action, resource)             boolean
 *   allowedIds(req, action, type)          'all' | 'none' | ids | { allExcept } — to filter a list
 *
 * Ownership ("my own reports") is a `where owner_id = me` in your query, not a statement. Never add
 * an `is_admin` column or check `session.roles` in a handler — the session's roles are a convenience
 * copy; decisions read the database through this plugin.
 */
import { db, logger } from '@/app'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { AccessDeniedError, AccountSuspendedError } from './errors'
import { actorLabel, audit } from './lib/audit'
import { accessFor, invalidateAccess, roleIdsFor, type Db } from './lib/access-for'
import { allowedIds as evaluateAllowedIds, decide, explain, type AllowedIds } from './lib/evaluate'
import { reconcileDeclared } from './lib/reconcile'
import { getDeclaration, initAccess, isAccessEnabled } from './lib/state'
import { accessInvitations, accessPeople, accessRoleMembers, accessRoles } from './schema'

export { AccessDeniedError, AccountSuspendedError } from './errors'
export { invalidateAccess, accessFor } from './lib/access-for'
export { AccessConfigError } from './lib/load-catalog'
export { isAccessEnabled, getDeclaration } from './lib/state'
export type { AllowedIds } from './lib/evaluate'

type WithUser = { user?: { acc?: string } | null }

const accountOf = (req: WithUser): string | null => req.user?.acc ?? null

/**
 * Loads `src/access.json` and reconciles the declared roles into the database. Called once at boot,
 * after the database is reachable. Without the file the plugin stays inert.
 */
export async function bootAccess(): Promise<void> {
  const declaration = initAccess()
  if (!declaration) return
  try {
    await reconcileDeclared(db, declaration, logger)
  } catch (error) {
    // 42P01: undefined_table — access.json is here but the database hasn't been migrated for it yet.
    const code =
      (error as { code?: string; cause?: { code?: string } }).code ??
      (error as { cause?: { code?: string } }).cause?.code
    if (code === '42P01') {
      throw new Error(
        'src/access.json is present but the access tables are missing — the platform migrations (src/_internal/db/) have not been applied to this database yet. Publishing applies them; locally, run `npm run db:deploy` and restart.',
        {
          cause: error,
        }
      )
    }
    throw error
  }
  invalidateAccess()
  logger.info(
    `Access: ${Object.keys(declaration.roles).length} roles, ${Object.keys(declaration.resources).length} resources.`
  )
}

/** May this account do `action` on `resource`? Unknown account, empty access, unknown action: no. */
export async function canAccount(
  accountId: string | null | undefined,
  action: string,
  resource: string
): Promise<boolean> {
  if (!accountId || !isAccessEnabled()) return false
  const { compiled } = await accessFor(db, accountId)
  return decide(compiled, action, resource)
}

export const can = (req: WithUser, action: string, resource: string) => canAccount(accountOf(req), action, resource)

export async function requireAccess(req: WithUser, action: string, resource: string): Promise<void> {
  if (!(await can(req, action, resource))) throw new AccessDeniedError(action, resource)
}

export async function allowedIds(req: WithUser, action: string, type: string): Promise<AllowedIds> {
  const accountId = accountOf(req)
  if (!accountId || !isAccessEnabled()) return 'none'
  const { compiled } = await accessFor(db, accountId)
  return evaluateAllowedIds(compiled, action, type)
}

/** The deciding statement too — for the admin API's Check access. */
export async function explainAccount(accountId: string, action: string, resource: string) {
  const { compiled } = await accessFor(db, accountId)
  return explain(compiled, action, resource)
}

/**
 * The role keys an account signs in with, after making sure a first-time account has a place
 * (RFC 0112 §5): the very first account becomes `admin`; later ones join `defaultRole`. Called when a
 * session is minted, so it also seeds the token's `roles`. Empty when the plugin is inert.
 */
export async function resolveSessionRoles(accountId: string, email?: string | null): Promise<string[]> {
  const declaration = getDeclaration()
  if (!declaration) return []
  // RFC 0124 §8.3 — a suspended account gets no session, at sign-in or at refresh.
  const [person] = await db
    .select({ suspendedAt: accessPeople.suspendedAt })
    .from(accessPeople)
    .where(eq(accessPeople.accountId, accountId))
  if (person?.suspendedAt) throw new AccountSuspendedError()
  await placeNewAccount(db, accountId, declaration.defaultRole, email ?? (await emailOf(accountId)))
  await touchSignIn(accountId)
  return (await accessFor(db, accountId)).roles
}

async function emailOf(accountId: string): Promise<string | null> {
  try {
    const result = await db.execute<{ email: string | null }>(
      sql`select email from accounts where id = ${accountId}::uuid`
    )
    return result.rows[0]?.email ?? null
  } catch {
    return null
  }
}

/** Stamps the last sign-in (RFC 0124 §8.2), at most once an hour per person. */
async function touchSignIn(accountId: string): Promise<void> {
  await db.execute(sql`
    insert into access_people (account_id, last_sign_in_at) values (${accountId}::uuid, now())
    on conflict (account_id) do update set last_sign_in_at = now()
    where access_people.last_sign_in_at is null or access_people.last_sign_in_at < now() - interval '1 hour'`)
}

async function placeNewAccount(
  client: Db,
  accountId: string,
  defaultRole: string,
  email: string | null
): Promise<void> {
  const owns = await client
    .select({ one: sql`1` })
    .from(accessRoleMembers)
    .where(and(eq(accessRoleMembers.memberType, 'account'), eq(accessRoleMembers.memberId, accountId)))
    .limit(1)
  if (owns.length > 0) return

  await client.transaction(async (tx) => {
    // Two first sign-ins at once must not both become admin.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('access-first-account'))`)
    // An open invitation for this address decides the role (RFC 0124 §8.1) — claimed first, so
    // exactly one sign-in accepts it.
    const invitation = email
      ? (
          await tx
            .update(accessInvitations)
            .set({ acceptedAt: new Date(), acceptedAccountId: accountId })
            .where(
              and(
                sql`lower(${accessInvitations.email}) = lower(${email})`,
                sql`${accessInvitations.acceptedAt} is null and ${accessInvitations.revokedAt} is null`
              )
            )
            .returning()
        )[0]
      : undefined
    if (invitation) {
      await audit(tx, { type: 'account', id: accountId }, 'invitation.accept', accountId, {
        invitation: invitation.id,
        role: invitation.roleKey,
        invitedBy: invitation.invitedBy,
      })
    }

    const [admin] = await tx.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, 'admin'))
    if (!admin) return
    const existingAdmin = await tx
      .select({ one: sql`1` })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.roleId, admin.id), eq(accessRoleMembers.memberType, 'account')))
      .limit(1)

    if (existingAdmin.length === 0) {
      await tx
        .insert(accessRoleMembers)
        .values({ roleId: admin.id, memberType: 'account', memberId: accountId })
        .onConflictDoNothing()
      return
    }
    // `user` is implicit for every account; only a different role needs a row. The invited role wins
    // over `defaultRole` while it still exists.
    const keys = [invitation?.roleKey, defaultRole].filter((key): key is string => !!key && key !== 'user')
    for (const key of invitation?.roleKey === 'user' ? [] : keys) {
      const [role] = await tx.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, key))
      if (!role) continue
      await tx
        .insert(accessRoleMembers)
        .values({ roleId: role.id, memberType: 'account', memberId: accountId })
        .onConflictDoNothing()
      break
    }
  })
  invalidateAccess(accountId)
}

/**
 * Dev sign-in's view of the model (RFC 0112 §11): the roles a "New test user" can be created into,
 * and each listed account's role names. Called only under `NODE_ENV=dev`, by `/auth/test/accounts`
 * (which cannot call `GET /access/roles` — that needs an admin session). Empty where the plugin is inert.
 */
export async function devAccessInfo(accountIds: string[]): Promise<{
  roleChoices: { key: string; name: string }[]
  rolesByAccount: Record<string, string[]>
  /** Of `accountIds`, the suspended ones (RFC 0124 §8.3) — the picker shows them as Suspended. */
  suspendedIds: string[]
  /** Open invitations that match no account yet — the picker lists them as Invited, so an invite can be tried. */
  invited: { id: string; email: string; name: string | null; roleName: string | null }[]
}> {
  if (!isAccessEnabled()) return { roleChoices: [], rolesByAccount: {}, suspendedIds: [], invited: [] }
  const roles = await db.select().from(accessRoles)
  const names = new Map(roles.map((role) => [role.id, role.name]))
  const memberships = accountIds.length
    ? await db
        .select()
        .from(accessRoleMembers)
        .where(and(eq(accessRoleMembers.memberType, 'account'), inArray(accessRoleMembers.memberId, accountIds)))
    : []
  const rolesByAccount: Record<string, string[]> = {}
  for (const row of memberships) (rolesByAccount[row.memberId] ??= []).push(names.get(row.roleId) ?? '')
  const suspended = accountIds.length
    ? await db
        .select({ id: accessPeople.accountId })
        .from(accessPeople)
        .where(and(inArray(accessPeople.accountId, accountIds), isNotNull(accessPeople.suspendedAt)))
    : []
  const open = await db
    .select()
    .from(accessInvitations)
    .where(and(isNull(accessInvitations.acceptedAt), isNull(accessInvitations.revokedAt)))
  const keyNames = new Map(roles.map((role) => [role.key, role.name]))
  return {
    roleChoices: roles.filter((role) => role.key !== 'admin').map((role) => ({ key: role.key, name: role.name })),
    rolesByAccount,
    suspendedIds: suspended.map((row) => row.id),
    invited: open.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      roleName: row.roleKey ? (keyNames.get(row.roleKey) ?? row.roleKey) : null,
    })),
  }
}

/** Dev sign-in's "New test user as <role>": adds the membership. Unknown role keys are ignored. */
export async function addAccountToRole(accountId: string, roleKey: string): Promise<void> {
  if (!isAccessEnabled()) return
  const [role] = await db.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, roleKey))
  if (!role) return
  await db
    .insert(accessRoleMembers)
    .values({ roleId: role.id, memberType: 'account', memberId: accountId })
    .onConflictDoNothing()
  invalidateAccess(accountId)
}

/** For an app that deletes accounts: drops their memberships and personal statements. */
export async function removeAccountAccess(accountId: string): Promise<void> {
  if (!isAccessEnabled()) return
  const { accessStatements } = await import('./schema')
  await db
    .delete(accessRoleMembers)
    .where(and(eq(accessRoleMembers.memberType, 'account'), eq(accessRoleMembers.memberId, accountId)))
  await db
    .delete(accessStatements)
    .where(and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, accountId)))
  invalidateAccess(accountId)
}

export { roleIdsFor }
export { accessRoleMembers, accessRoles, accessStatements, accessSource } from './schema'
