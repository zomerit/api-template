import { db } from '@/app'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { accessRoleMembers, accessRoles } from '../schema'

// RFC 0124 §8 — the people of an app: its accounts joined with the plugin's own columns, plus the
// invitations nobody has accepted yet. `accounts` belongs to the app, so it is read with raw SQL, as
// `describeAccounts` does; its creation column is `created` or `created_at`, and one with neither
// reads as null.

export type PersonStatus = 'active' | 'invited' | 'expired' | 'suspended'

export type Person = {
  id: string
  kind: 'account' | 'invitation'
  email: string
  name: string | null
  roles: string[]
  status: PersonStatus
  /** When the account was created (`created` or `created_at`), or the invitation's `invited_at`. */
  joinedAt: string | null
  lastSignInAt: string | null
}

export type PeopleCounts = { total: number } & Record<PersonStatus, number>

export type ListPeopleArgs = {
  q?: string
  role?: string
  status?: PersonStatus
  cursor?: string
  limit?: number
}

export const MAX_LIMIT = 100
export const DEFAULT_LIMIT = 50
/** An open invitation older than this is "expired" in the list; it can still be accepted or sent again. */
export const INVITATION_DAYS = 7

type Row = {
  id: string
  kind: 'account' | 'invitation'
  email: string
  name: string | null
  joined: string | null
  sort_key: string
  last_sign_in_at: string | null
  status: PersonStatus
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`)

/** Postgres reports a missing column as 42703 — the app's `accounts` has no such column. */
const missingColumn = (error: unknown) =>
  ((error as { code?: string; cause?: { code?: string } })?.code ??
    (error as { cause?: { code?: string } })?.cause?.code) === '42703'

type CreatedColumn = 'created' | 'created_at' | null

const peopleSource = (createdColumn: CreatedColumn) => sql`
  select a.id::text as id, 'account'::text as kind, a.email::text as email,
         nullif(btrim(concat_ws(' ', a.first_name, a.last_name)), '') as name,
         ${createdColumn ? sql`${sql.identifier('a')}.${sql.identifier(createdColumn)}::timestamptz` : sql`null::timestamptz`} as joined,
         p.last_sign_in_at,
         (case when p.suspended_at is not null then 'suspended' else 'active' end)::text as status,
         a.id::text as role_subject, null::text as invited_role
  from accounts a left join access_people p on p.account_id = a.id
  union all
  select i.id::text, 'invitation'::text, i.email, i.name, i.invited_at, null::timestamptz,
         (case when i.invited_at > now() - make_interval(days => ${INVITATION_DAYS}) then 'invited' else 'expired' end)::text,
         null::text, i.role_key
  from access_invitations i
  where i.accepted_at is null and i.revoked_at is null
    and not exists (select 1 from accounts x where lower(x.email) = lower(i.email))`

/** Tries each name the creation column goes by, then none. */
async function withCreatedFallback<T>(run: (createdColumn: CreatedColumn) => Promise<T>): Promise<T> {
  for (const column of ['created', 'created_at'] as const) {
    try {
      return await run(column)
    } catch (error) {
      if (!missingColumn(error)) throw error
    }
  }
  return run(null)
}

export async function countPeople(): Promise<PeopleCounts> {
  const result = await withCreatedFallback((createdColumn) =>
    db.execute<{ status: PersonStatus; count: number }>(
      sql`select status, count(*)::int as count from (${peopleSource(createdColumn)}) people group by status`
    )
  )
  const counts: PeopleCounts = { total: 0, active: 0, invited: 0, expired: 0, suspended: 0 }
  for (const row of result.rows) {
    counts[row.status] = row.count
    counts.total += row.count
  }
  return counts
}

function decodeCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (!cursor) return null
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { at?: unknown; id?: unknown }
    return typeof parsed.at === 'string' && typeof parsed.id === 'string' ? { at: parsed.at, id: parsed.id } : null
  } catch {
    return null
  }
}

const encodeCursor = (row: Row) => Buffer.from(JSON.stringify({ at: row.sort_key, id: row.id })).toString('base64url')

/** Role keys per account id (declared and app roles; `user` is implied and not listed). */
async function rolesOfAccounts(ids: string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>()
  if (ids.length === 0) return found
  const rows = await db
    .select({ memberId: accessRoleMembers.memberId, key: accessRoles.key })
    .from(accessRoleMembers)
    .innerJoin(accessRoles, eq(accessRoles.id, accessRoleMembers.roleId))
    .where(and(eq(accessRoleMembers.memberType, 'account'), inArray(accessRoleMembers.memberId, ids)))
  for (const row of rows) found.set(row.memberId, [...(found.get(row.memberId) ?? []), row.key])
  for (const [id, keys] of found) found.set(id, keys.sort())
  return found
}

export async function listPeople(args: ListPeopleArgs): Promise<{ people: Person[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), MAX_LIMIT)
  const cursor = decodeCursor(args.cursor)
  const q = args.q?.trim()

  const filters = [
    q
      ? sql`(email ilike ${'%' + escapeLike(q) + '%'} or coalesce(name, '') ilike ${'%' + escapeLike(q) + '%'})`
      : undefined,
    args.status ? sql`status = ${args.status}` : undefined,
    args.role
      ? sql`(invited_role = ${args.role} or exists (
          select 1 from access_role_members m join access_roles r on r.id = m.role_id
          where m.member_type = 'account' and m.member_id::text = role_subject and r.key = ${args.role}))`
      : undefined,
    cursor ? sql`(sort_key, id) < (${cursor.at}::timestamptz, ${cursor.id})` : undefined,
  ].filter((part) => part !== undefined)
  const where = filters.length ? sql`where ${sql.join(filters, sql` and `)}` : sql``

  const result = await withCreatedFallback((createdColumn) =>
    db.execute<Row & { invited_role: string | null; role_subject: string | null }>(sql`
      select *, sort_key::text as sort_text from (
        select people.*, coalesce(joined, 'epoch'::timestamptz) as sort_key from (${peopleSource(createdColumn)}) people
      ) ordered ${where}
      order by sort_key desc, id desc limit ${limit + 1}`)
  )
  const rows = result.rows as unknown as (Row & {
    invited_role: string | null
    role_subject: string | null
    sort_text: string
  })[]
  const page = rows.slice(0, limit).map((row) => ({ ...row, sort_key: row.sort_text }))
  const roles = await rolesOfAccounts(page.filter((row) => row.kind === 'account').map((row) => row.id))

  const toIso = (value: string | Date | null) => (value ? new Date(value).toISOString() : null)
  return {
    people: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      email: row.email,
      name: row.name,
      roles: row.kind === 'account' ? (roles.get(row.id) ?? []) : row.invited_role ? [row.invited_role] : [],
      status: row.status,
      joinedAt: toIso(row.joined),
      lastSignInAt: toIso(row.last_sign_in_at),
    })),
    nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
  }
}

/** One account or open invitation by id, in the list's shape; null when neither exists. */
export async function findPerson(id: string): Promise<Person | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const result = await withCreatedFallback((createdColumn) =>
    db.execute<Row & { invited_role: string | null }>(
      sql`select * from (${peopleSource(createdColumn)}) people where id = ${id} limit 1`
    )
  )
  const row = result.rows[0] as (Row & { invited_role: string | null }) | undefined
  if (!row) return null
  const roles = row.kind === 'account' ? ((await rolesOfAccounts([row.id])).get(row.id) ?? []) : []
  const toIso = (value: string | Date | null) => (value ? new Date(value).toISOString() : null)
  return {
    id: row.id,
    kind: row.kind,
    email: row.email,
    name: row.name,
    roles: row.kind === 'invitation' && row.invited_role ? [row.invited_role] : roles,
    status: row.status,
    joinedAt: toIso(row.joined),
    lastSignInAt: toIso(row.last_sign_in_at),
  }
}

/** Admins who are not suspended — the suspend guardrail keeps at least one (RFC 0124 §5.5). */
export async function countActiveAdmins(): Promise<number> {
  const result = await db.execute<{ count: number }>(sql`
    select count(*)::int as count
    from access_role_members m
    join access_roles r on r.id = m.role_id and r.key = 'admin'
    left join access_people p on p.account_id = m.member_id
    where m.member_type = 'account' and p.suspended_at is null`)
  return result.rows[0]?.count ?? 0
}
