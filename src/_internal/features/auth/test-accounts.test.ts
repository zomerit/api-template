import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse } from '@/generated'
import testAccounts, { DEV_ACCOUNTS_LIMIT } from './test-accounts'

const state = vi.hoisted(() => ({
  env: 'dev',
  calls: [] as unknown[],
  rows: [] as { id: string; email: string | null; firstName: string | null; lastName: string | null }[],
  access: { roleChoices: [], rolesByAccount: {} } as {
    roleChoices: { key: string; name: string }[]
    rolesByAccount: Record<string, string[]>
    invited?: { id: string; email: string; name: string | null; roleName: string | null }[]
  },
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
vi.mock('@internal/features/access', () => ({
  devAccessInfo: async () => state.access,
}))

describe('GET /auth/test/accounts', () => {
  beforeEach(() => {
    state.env = 'dev'
    state.calls = []
    state.rows = []
    state.access = { roleChoices: [], rolesByAccount: {} }
  })

  it('lists the four sign-in columns, newest first, capped', async () => {
    state.rows = [{ id: 'a1', email: 'alice@example.test', firstName: 'Alice', lastName: null }]

    expect(await testAccounts()).toEqual({
      accounts: [{ id: 'a1', email: 'alice@example.test', firstName: 'Alice', lastName: null, roles: [] }],
      roleChoices: [],
    })
    const args = state.calls[0] as { columns: Record<string, boolean>; limit: number }
    expect(Object.keys(args.columns).sort()).toEqual(['email', 'firstName', 'id', 'lastName'])
    expect(args.limit).toBe(DEV_ACCOUNTS_LIMIT)
  })

  it('lists each account’s roles and the roles a new test user can join (RFC 0112 §11)', async () => {
    state.rows = [{ id: 'a1', email: 'alice@example.test', firstName: 'Alice', lastName: null }]
    state.access = { roleChoices: [{ key: 'finance', name: 'Finance' }], rolesByAccount: { a1: ['Finance', 'User'] } }

    const res = (await testAccounts()) as { accounts: { roles: string[] }[]; roleChoices: unknown[] }

    expect(res.accounts[0].roles).toEqual(['Finance', 'User'])
    expect(res.roleChoices).toEqual([{ key: 'finance', name: 'Finance' }])
  })

  it('lists an open invitation with its first and last name, for the account its sign-in makes (RFC 0156)', async () => {
    state.access.invited = [
      { id: 'i1', email: 'jan@example.test', name: 'Jan de Vries', roleName: 'Finance' },
      { id: 'i2', email: 'who@example.test', name: null, roleName: null },
    ]
    const { accounts } = (await testAccounts()) as { accounts: unknown[] }
    expect(accounts).toEqual([
      {
        id: 'i1',
        email: 'jan@example.test',
        firstName: 'Jan',
        lastName: 'de Vries',
        roles: ['Finance'],
        status: 'invited',
      },
      { id: 'i2', email: 'who@example.test', firstName: null, lastName: null, roles: [], status: 'invited' },
    ])
  })

  it('refuses outside dev without touching the database', async () => {
    state.env = 'prod'

    const res = await testAccounts()

    expect(res).toBeInstanceOf(HttpResponse)
    expect((res as HttpResponse).status).toBe(401)
    expect(state.calls).toHaveLength(0)
  })
})
