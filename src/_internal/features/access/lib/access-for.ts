import { and, eq, inArray, or } from 'drizzle-orm'
import type { Compiled, RawStatement } from './evaluate'
import { compile } from './evaluate'
import { accessPeople, accessRoleMembers, accessRoles, accessStatements } from '../schema'
import { getCatalog } from './state'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = NodePgDatabase<any>

const CACHE_TTL_MS = 30_000
const CACHE_MAX = 1_000
/** How far role inclusion is followed (RFC 0112 §6.1) — also what keeps a bad cycle finite. */
const MAX_DEPTH = 5

export type AccountAccess = { compiled: Compiled; roles: string[] }

const cache = new Map<string, { at: number; value: AccountAccess }>()

/** Drops one account's cached access, or all of it — called after every write through the admin API (RFC 0112 §6.3). */
export function invalidateAccess(accountId?: string) {
  if (accountId) cache.delete(accountId)
  else cache.clear()
}

/** The role ids an account holds: its own memberships, `user`, and whatever those include, ≤ MAX_DEPTH deep. */
export async function roleIdsFor(db: Db, accountId: string): Promise<Map<string, string>> {
  const direct = await db
    .select({ id: accessRoleMembers.roleId })
    .from(accessRoleMembers)
    .where(and(eq(accessRoleMembers.memberType, 'account'), eq(accessRoleMembers.memberId, accountId)))
  const [user] = await db.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, 'user'))

  const found = new Set<string>([...direct.map((row) => row.id), ...(user ? [user.id] : [])])
  let frontier = [...found]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    // "(R ← S)" is stored as role R having member S, so S inherits R.
    const parents = await db
      .select({ id: accessRoleMembers.roleId })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.memberType, 'role'), inArray(accessRoleMembers.memberId, frontier)))
    frontier = parents.map((row) => row.id).filter((id) => !found.has(id))
    frontier.forEach((id) => found.add(id))
  }
  if (found.size === 0) return new Map()
  const roles = await db
    .select({ id: accessRoles.id, key: accessRoles.key })
    .from(accessRoles)
    .where(inArray(accessRoles.id, [...found]))
  return new Map(roles.map((role) => [role.id, role.key]))
}

/** The account's compiled statements and role keys — cached 30 s per process. */
export async function accessFor(db: Db, accountId: string): Promise<AccountAccess> {
  const hit = cache.get(accountId)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  const catalog = getCatalog()
  if (!catalog) return { compiled: { allow: [], deny: [] }, roles: [] }

  const roles = await roleIdsFor(db, accountId)

  // RFC 0124 §8.3 — a suspended account is `deny * on *`, before anything else, so `can`,
  // `requireAccess`, `allowedIds` and `x-access` all say no without a new check in any feature.
  // Its roles are kept (restoring brings back exactly what it had).
  const [person] = await db
    .select({ suspendedAt: accessPeople.suspendedAt })
    .from(accessPeople)
    .where(eq(accessPeople.accountId, accountId))
  if (person?.suspendedAt) {
    const suspended = {
      compiled: { allow: [], deny: [{ action: '*', resource: '*', effect: 'deny' as const }] },
      roles: [...roles.values()].sort(),
    }
    remember(accountId, suspended)
    return suspended
  }

  const rows = await db
    .select()
    .from(accessStatements)
    .where(
      or(
        and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, accountId)),
        roles.size > 0
          ? and(eq(accessStatements.subjectType, 'role'), inArray(accessStatements.subjectId, [...roles.keys()]))
          : undefined
      )
    )

  const statements: RawStatement[] = rows.map((row) => {
    const effect = row.effect === 'deny' ? 'deny' : 'allow'
    return row.permission
      ? { effect, permission: row.permission }
      : { effect, action: row.action ?? '', resource: row.resource ?? '' }
  })
  // `admin` is built in: it may do everything, and its statements are never stored (§5.2).
  if ([...roles.values()].includes('admin')) statements.push({ effect: 'allow', action: '*', resource: '*' })

  const value = { compiled: compile(statements, catalog), roles: [...roles.values()].sort() }
  remember(accountId, value)
  return value
}

function remember(accountId: string, value: AccountAccess) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
  cache.set(accountId, { at: Date.now(), value })
}
