import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse } from '@/generated'

const state = vi.hoisted(() => ({
  env: 'dev',
  calls: [] as unknown[],
  rows: [] as { id: string; email: string | null; firstName: string | null; lastName: string | null }[],
}))

vi.mock('@/app', () => ({
  db: {
    query: {
      accounts: {
        findMany: async (args: unknown) => {
          state.calls.push(args)
          return state.rows
        },
      },
    },
  },
}))
vi.mock('@/config', () => ({
  get config() {
    return { env: state.env }
  },
}))
vi.mock('@/db', () => ({ accounts: { email: 'email', created: 'created' } }))

describe('GET /auth/test/accounts', () => {
  let testAccounts: typeof import('./test-accounts').default
  let DEV_ACCOUNTS_LIMIT: typeof import('./test-accounts').DEV_ACCOUNTS_LIMIT

  beforeEach(async () => {
    ;({ default: testAccounts, DEV_ACCOUNTS_LIMIT } = await import('./test-accounts'))
    state.env = 'dev'
    state.calls = []
    state.rows = []
  })

  it('lists the four sign-in columns, newest first, capped', async () => {
    state.rows = [{ id: 'a1', email: 'alice@example.test', firstName: 'Alice', lastName: null }]

    expect(await testAccounts()).toEqual({
      accounts: [{ id: 'a1', email: 'alice@example.test', firstName: 'Alice', lastName: null }],
    })
    const args = state.calls[0] as { columns: Record<string, boolean>; limit: number }
    expect(Object.keys(args.columns).sort()).toEqual(['email', 'firstName', 'id', 'lastName'])
    expect(args.limit).toBe(DEV_ACCOUNTS_LIMIT)
  })

  it('refuses outside dev without touching the database', async () => {
    state.env = 'prod'

    const res = await testAccounts()

    expect(res).toBeInstanceOf(HttpResponse)
    expect((res as HttpResponse).status).toBe(401)
    expect(state.calls).toHaveLength(0)
  })
})
