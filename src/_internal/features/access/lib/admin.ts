import { db } from '@/app'
import { HttpResponse, HttpStatus } from '@/generated'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { accessRoleMembers, accessRoles, accessStatements, type AccessRoleRow } from '../schema'
import { canAccount } from '../index'
import { ACCESS_RESOURCE, type AccessDeclaration } from './load-catalog'
import { getDeclaration } from './state'

// Shared by the admin API's handlers (RFC 0112 §8–9): the access gate, the role shape, statement
// validation and the guardrails. Every guardrail is a 409 whose message the editor shows as-is.

export type StatementInput = { effect: 'allow' | 'deny'; permission?: string; action?: string; resource?: string }

const MAX_DEPTH = 5

/** 404 where the app has no access model; 403 unless the caller may `action` on `access`. */
export async function gate(
  req: { user?: { acc?: string } | null; studio?: unknown },
  action: 'view' | 'edit'
): Promise<HttpResponse | null> {
  if (!getDeclaration()) return new HttpResponse(HttpStatus.NOT_FOUND, 'This app has no access model')
  // RFC 0124 §6.2 — a verified Studio principal is admin-equivalent on the `access` resource only.
  // The auth middleware lets one through on `x-studio` operations alone.
  if (req.studio) return null
  if (!(await canAccount(req.user?.acc, action, ACCESS_RESOURCE))) {
    return new HttpResponse(HttpStatus.FORBIDDEN, 'You do not have access to manage access')
  }
  return null
}

export const conflict = (message: string) => new HttpResponse(HttpStatus.CONFLICT, message)
export const notFound = (what = 'role') => new HttpResponse(HttpStatus.NOT_FOUND, `No such ${what}`)

export async function findRole(id: string): Promise<AccessRoleRow | null> {
  const [row] = await db.select().from(accessRoles).where(eq(accessRoles.id, id))
  return row ?? null
}

/** Keys of the roles `roleId` includes: it is a member of each of them. */
export async function includesOf(roleId: string): Promise<string[]> {
  const rows = await db
    .select({ key: accessRoles.key })
    .from(accessRoleMembers)
    .innerJoin(accessRoles, eq(accessRoles.id, accessRoleMembers.roleId))
    .where(and(eq(accessRoleMembers.memberType, 'role'), eq(accessRoleMembers.memberId, roleId)))
  return rows.map((row) => row.key).sort()
}

export function toStatement(row: {
  effect: string
  permission: string | null
  action: string | null
  resource: string | null
}) {
  return {
    effect: row.effect === 'deny' ? ('deny' as const) : ('allow' as const),
    ...(row.permission ? { permission: row.permission } : { action: row.action ?? '', resource: row.resource ?? '' }),
  }
}

export async function roleDto(role: AccessRoleRow) {
  const [statements, includes, [{ count }]] = await Promise.all([
    db
      .select()
      .from(accessStatements)
      .where(and(eq(accessStatements.subjectType, 'role'), eq(accessStatements.subjectId, role.id))),
    includesOf(role.id),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.roleId, role.id), eq(accessRoleMembers.memberType, 'account'))),
  ])
  return {
    id: role.id,
    key: role.key,
    name: role.name,
    description: role.description,
    source: role.source,
    includes,
    statements: statements.map(toStatement),
    memberCount: count,
  }
}

/** A sentence for the first statement that names something the app never declared, else null. */
export function validateStatements(statements: StatementInput[]): string | null {
  const declaration = getDeclaration()!
  for (const statement of statements) {
    const error = statementError(statement, declaration)
    if (error) return error
  }
  return null
}

function statementError(statement: StatementInput, declaration: AccessDeclaration): string | null {
  const hasPermission = statement.permission !== undefined
  const hasPair = statement.action !== undefined || statement.resource !== undefined
  if (hasPermission === hasPair || (hasPair && (!statement.action || !statement.resource))) {
    return 'A statement is either a permission or an action on a resource.'
  }
  if (hasPermission) {
    return declaration.permissions[statement.permission!]
      ? null
      : `"${statement.permission}" is not a permission this app declares.`
  }
  const { action, resource } = statement as { action: string; resource: string }
  if (resource === '*') {
    return action === '*' || declaration.actions[action] ? null : `"${action}" is not an action this app declares.`
  }
  const type = resource.split('/')[0]
  const declared = declaration.resources[type]
  if (!declared) return `"${type}" is not a resource this app declares.`
  if (action !== '*' && !declared.actions.includes(action)) return `"${action}" is not an action on ${type}.`
  if (/\*./.test(resource.replace(/\/\*$/, ''))) return `"*" may only be the last part of a resource.`
  return null
}

/** Ids of accounts in the built-in `admin` role. */
export async function adminAccountIds(): Promise<Set<string>> {
  const [admin] = await db.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, 'admin'))
  if (!admin) return new Set()
  const rows = await db
    .select({ id: accessRoleMembers.memberId })
    .from(accessRoleMembers)
    .where(and(eq(accessRoleMembers.roleId, admin.id), eq(accessRoleMembers.memberType, 'account')))
  return new Set(rows.map((row) => row.id))
}

/** Does this role, or a role it inherits, carry a deny? Such a role must never reach an admin. */
export async function roleCarriesDeny(roleId: string): Promise<boolean> {
  const seen = new Set<string>([roleId])
  let frontier = [roleId]
  for (let depth = 0; depth <= MAX_DEPTH && frontier.length > 0; depth++) {
    const [deny] = await db
      .select({ one: sql`1` })
      .from(accessStatements)
      .where(
        and(
          eq(accessStatements.subjectType, 'role'),
          inArray(accessStatements.subjectId, frontier),
          eq(accessStatements.effect, 'deny')
        )
      )
      .limit(1)
    if (deny) return true
    const parents = await db
      .select({ id: accessRoleMembers.roleId })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.memberType, 'role'), inArray(accessRoleMembers.memberId, frontier)))
    frontier = parents.map((row) => row.id).filter((id) => !seen.has(id))
    frontier.forEach((id) => seen.add(id))
  }
  return false
}

/** Role ids reachable by including upward from `roleIds` — what including them would pull in. */
export async function inheritedRoleIds(roleIds: string[]): Promise<Set<string>> {
  const seen = new Set<string>(roleIds)
  let frontier = roleIds
  for (let depth = 0; depth <= MAX_DEPTH && frontier.length > 0; depth++) {
    const parents = await db
      .select({ id: accessRoleMembers.roleId })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.memberType, 'role'), inArray(accessRoleMembers.memberId, frontier)))
    frontier = parents.map((row) => row.id).filter((id) => !seen.has(id))
    frontier.forEach((id) => seen.add(id))
  }
  return seen
}

/** Email and name for member rows, read from the app's own `accounts` table (the plugin cannot import it). */
export async function describeAccounts(
  ids: string[]
): Promise<{ id: string; email: string | null; name: string | null }[]> {
  if (ids.length === 0) return []
  try {
    const result = await db.execute<{
      id: string
      email: string | null
      first_name: string | null
      last_name: string | null
    }>(
      sql`select id, email, first_name, last_name from accounts where id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `
      )})`
    )
    const found = new Map(
      result.rows.map((row) => [
        row.id,
        { id: row.id, email: row.email, name: [row.first_name, row.last_name].filter(Boolean).join(' ') || null },
      ])
    )
    return ids.map((id) => found.get(id) ?? { id, email: null, name: null })
  } catch {
    return ids.map((id) => ({ id, email: null, name: null }))
  }
}
