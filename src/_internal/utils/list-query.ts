import { asc, desc, type AnyColumn, type SQL } from 'drizzle-orm'

/**
 * RFC 0151 §4.2 — the one list contract. A list endpoint that can grow past a few hundred rows takes
 * `limit` (default 50, at most 200), `offset` and `sort` (`field` or `-field`), and answers
 * `{ items, total }`. `parseListQuery` reads and checks the three; a bad value throws
 * `ListQueryError`, which the router answers with 400.
 *
 * ```ts
 * const list = parseListQuery(req, { sortable: ['createdAt', 'number', 'customer'], defaultSort: '-createdAt' })
 * const where = and(eq(invoices.orgId, orgId), allowedWhere)
 * const [items, [{ total }]] = await Promise.all([
 *   db.select().from(invoices).where(where).orderBy(...listOrderBy(list.orderBy, invoices)).limit(list.limit).offset(list.offset),
 *   db.select({ total: count() }).from(invoices).where(where),
 * ])
 * return { items, total }
 * ```
 */

export const LIST_DEFAULT_LIMIT = 50
export const LIST_MAX_LIMIT = 200

export type SortDirection = 'asc' | 'desc'
export type ListOrder<F extends string = string> = { field: F | 'id'; direction: SortDirection }

export type ListQuery<F extends string = string> = {
  limit: number
  offset: number
  /** The sort asked for, then `id` as the tie-breaker, so pages never overlap. */
  orderBy: ListOrder<F>[]
}

export type ListQueryOptions<F extends string> = {
  /** The fields the feature lets a list be sorted by. Anything else is a 400. */
  sortable: readonly F[]
  /** `field` or `-field`; used when the request names no sort. Default `-id` (newest first: ids are UUID v7). */
  defaultSort?: `${F}` | `-${F}` | 'id' | '-id'
  /** Lower than 200 when a row is heavy. Never higher. */
  maxLimit?: number
  /** Fields that are unique on their own, so need no `id` tie-breaker. `id` always is. */
  unique?: readonly F[]
}

/** A `limit`, `offset` or `sort` the endpoint does not accept. The router answers it with 400. */
export class ListQueryError extends Error {
  readonly status = 400
  constructor(message: string) {
    super(message)
    this.name = 'ListQueryError'
  }
}

type RequestLike = { query?: Record<string, unknown> | null; params?: Record<string, unknown> | null }

function readParam(req: RequestLike, name: string): unknown {
  const fromParams = req.params?.[name]
  const value = fromParams !== undefined ? fromParams : req.query?.[name]
  return Array.isArray(value) ? value[value.length - 1] : value
}

function readInteger(req: RequestLike, name: string, fallback: number, min: number, max: number): number {
  const raw = readParam(req, name)
  if (raw === undefined || raw === null || raw === '') return fallback
  const value = typeof raw === 'number' ? raw : /^\d{1,9}$/.test(String(raw)) ? Number(raw) : Number.NaN
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ListQueryError(`'${name}' must be a whole number from ${min} to ${max}`)
  }
  return value
}

function parseSort<F extends string>(value: string, sortable: readonly F[]): ListOrder<F> {
  const direction: SortDirection = value.startsWith('-') ? 'desc' : 'asc'
  const field = (direction === 'desc' ? value.slice(1) : value) as F | 'id'
  if (field !== 'id' && !sortable.includes(field as F)) {
    const allowed = ['id', ...sortable].join(', ')
    throw new ListQueryError(`This list cannot be sorted by '${field.slice(0, 64)}'. Sort by one of: ${allowed}`)
  }
  return { field, direction }
}

export function parseListQuery<F extends string>(req: RequestLike, options: ListQueryOptions<F>): ListQuery<F> {
  const maxLimit = Math.min(options.maxLimit ?? LIST_MAX_LIMIT, LIST_MAX_LIMIT)
  const limit = readInteger(req, 'limit', Math.min(LIST_DEFAULT_LIMIT, maxLimit), 1, maxLimit)
  const offset = readInteger(req, 'offset', 0, 0, 1_000_000_000)

  const raw = readParam(req, 'sort')
  const requested = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : (options.defaultSort ?? '-id')
  const primary = parseSort(requested, options.sortable)

  const orderBy: ListOrder<F>[] = [primary]
  const unique = primary.field === 'id' || (options.unique ?? []).includes(primary.field as F)
  if (!unique) orderBy.push({ field: 'id', direction: primary.direction })
  return { limit, offset, orderBy }
}

/**
 * `orderBy` as drizzle `asc()`/`desc()` over the table's columns, keyed by field name. A field the
 * table has no column for is a programming error in the feature, so it throws.
 */
export function listOrderBy<F extends string>(orderBy: ListOrder<F>[], columns: object): SQL[] {
  return orderBy.map(({ field, direction }) => {
    const column = (columns as Record<string, AnyColumn | undefined>)[field]
    if (!column) throw new Error(`listOrderBy: no column for sort field '${field}'`)
    return direction === 'asc' ? asc(column) : desc(column)
  })
}
