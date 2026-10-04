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
import { and, eq, inArray, sql } from 'drizzle-orm'
import { AccessDeniedError } from './errors'
import { accessFor, invalidateAccess, roleIdsFor, type Db } from './lib/access-for'
import { allowedIds as evaluateAllowedIds, decide, explain, type AllowedIds } from './lib/evaluate'
import { reconcileDeclared } from './lib/reconcile'
import { getDeclaration, initAccess, isAccessEnabled } from './lib/state'
import { accessRoleMembers, accessRoles } from './schema'

export { AccessDeniedError } from './errors'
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
export async function resolveSessionRoles(accountId: string): Promise<string[]> {
  const declaration = getDeclaration()
  if (!declaration) return []
  await placeNewAccount(db, accountId, declaration.defaultRole)
  return (await accessFor(db, accountId)).roles
}

async function placeNewAccount(client: Db, accountId: string, defaultRole: string): Promise<void> {
  const owns = await client
    .select({ one: sql`1` })
    .from(accessRoleMembers)
    .where(and(eq(accessRoleMembers.memberType, 'account'), eq(accessRoleMembers.memberId, accountId)))
    .limit(1)
  if (owns.length > 0) return

  await client.transaction(async (tx) => {
    // Two first sign-ins at once must not both become admin.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('access-first-account'))`)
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
    // `user` is implicit for every account; only a different default needs a row.
    if (defaultRole === 'user') return
    const [role] = await tx.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, defaultRole))
    if (role)
      await tx
        .insert(accessRoleMembers)
        .values({ roleId: role.id, memberType: 'account', memberId: accountId })
        .onConflictDoNothing()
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
}> {
  if (!isAccessEnabled()) return { roleChoices: [], rolesByAccount: {} }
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
  return {
    roleChoices: roles.filter((role) => role.key !== 'admin').map((role) => ({ key: role.key, name: role.name })),
    rolesByAccount,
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
