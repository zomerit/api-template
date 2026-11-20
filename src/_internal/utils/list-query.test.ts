import { describe, expect, it } from 'vitest'
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { LIST_MAX_LIMIT, ListQueryError, listOrderBy, parseListQuery } from './list-query'

const SORTABLE = ['createdAt', 'number'] as const
const req = (query: Record<string, unknown>) => ({ query })

describe('parseListQuery', () => {
  it('defaults to the first 50 rows, newest first', () => {
    expect(parseListQuery(req({}), { sortable: SORTABLE })).toEqual({
      limit: 50,
      offset: 0,
      orderBy: [{ field: 'id', direction: 'desc' }],
    })
  })

  it('reads limit, offset and a descending sort, with id as the tie-breaker', () => {
    expect(parseListQuery(req({ limit: '20', offset: '40', sort: '-createdAt' }), { sortable: SORTABLE })).toEqual({
      limit: 20,
      offset: 40,
      orderBy: [
        { field: 'createdAt', direction: 'desc' },
        { field: 'id', direction: 'desc' },
      ],
    })
  })

  it('reads typed params the router already coerced', () => {
    const list = parseListQuery({ params: { limit: 10, offset: 0 }, query: { limit: '99' } }, { sortable: SORTABLE })
    expect(list.limit).toBe(10)
  })

  it('uses the default sort, and skips the tie-breaker for a unique field', () => {
    const list = parseListQuery(req({}), { sortable: SORTABLE, defaultSort: 'number', unique: ['number'] })
    expect(list.orderBy).toEqual([{ field: 'number', direction: 'asc' }])
  })

  it('refuses a field the feature does not list as sortable', () => {
    expect(() => parseListQuery(req({ sort: 'passwordHash' }), { sortable: SORTABLE })).toThrow(ListQueryError)
    expect(() => parseListQuery(req({ sort: '-passwordHash' }), { sortable: SORTABLE })).toThrow(/createdAt, number/)
  })

  it('refuses a limit outside 1–200, or past a lower maxLimit', () => {
    for (const limit of ['0', '-1', '201', '1.5', 'ten', String(LIST_MAX_LIMIT + 1)]) {
      expect(() => parseListQuery(req({ limit }), { sortable: SORTABLE })).toThrow(ListQueryError)
    }
    expect(() => parseListQuery(req({ limit: '100' }), { sortable: SORTABLE, maxLimit: 50 })).toThrow(/1 to 50/)
    expect(parseListQuery(req({}), { sortable: SORTABLE, maxLimit: 20 }).limit).toBe(20)
  })

  it('never lets maxLimit go above 200', () => {
    expect(() => parseListQuery(req({ limit: '500' }), { sortable: SORTABLE, maxLimit: 1000 })).toThrow(ListQueryError)
  })

  it('refuses a negative offset', () => {
    expect(() => parseListQuery(req({ offset: '-5' }), { sortable: SORTABLE })).toThrow(ListQueryError)
  })

  it('carries status 400', () => {
    expect(new ListQueryError('x').status).toBe(400)
  })
})

describe('listOrderBy', () => {
  const invoices = pgTable('invoices', { id: uuid().primaryKey(), number: text(), createdAt: timestamp() })

  it('maps each field to its column', () => {
    const order = parseListQuery(req({ sort: '-createdAt' }), { sortable: SORTABLE })
    expect(listOrderBy(order.orderBy, invoices)).toHaveLength(2)
  })

  it('throws for a field the table has no column for', () => {
    expect(() => listOrderBy([{ field: 'missing', direction: 'asc' }], invoices)).toThrow(/missing/)
  })
})
