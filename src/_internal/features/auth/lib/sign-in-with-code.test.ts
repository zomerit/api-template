import { logger } from '@/app'
import { DrizzleQueryError } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionFromIdToken } from './sign-in-with-code'

type Row = { id: string; firstName: string | null; lastName: string | null }

const state = vi.hoisted(() => ({
  claim: {} as Record<string, unknown>,
  /** The account the app already has; undefined for a first sign-in. */
  account: undefined as { id: string; firstName: string | null; lastName: string | null } | undefined,
  created: [] as unknown[],
  saved: [] as unknown[],
  save: async (_values: object): Promise<unknown[]> => [],
}))

vi.mock('@/app', () => ({
  db: {
    update: () => ({
      set: (values: object) => ({
        where: () => ({
          returning: () => {
            state.saved.push(values)
            return state.save(values)
          },
        }),
      }),
    }),
  },
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/config', () => ({ config: { oidc: { clientId: 'client-1' }, auth: { sessionTtlSeconds: 3600 } } }))
vi.mock('@/db', () => ({ accounts: { id: 'id', firstName: 'first_name', lastName: 'last_name' } }))
vi.mock('@/features', () => ({
  getOrCreateAccount: async (email: string, firstName?: string, lastName?: string): Promise<Row> => {
    if (state.account) return state.account
    state.created.push({ email, firstName, lastName })
    return { id: 'new', firstName: firstName ?? null, lastName: lastName ?? null }
  },
}))
vi.mock('@internal/features/access', () => ({ resolveSessionRoles: async () => ['user'] }))
vi.mock('./decode-token', () => ({ decodeToken: async () => state.claim }))

describe('sessionFromIdToken — names (RFC 0156)', () => {
  beforeEach(() => {
    state.claim = { sub: 'u1', email: 'jan@acme.com', name: 'Jan van der Berg' }
    state.account = undefined
    state.created = []
    state.saved = []
    state.save = async (values) => [{ ...state.account, ...values }]
  })

  it('creates a first account with the name typed at sign-up, first and last apart', async () => {
    const session = await sessionFromIdToken('id')
    expect(state.created).toEqual([{ email: 'jan@acme.com', firstName: 'Jan', lastName: 'van der Berg' }])
    expect(session).toMatchObject({ acc: 'new', firstName: 'Jan', lastName: 'van der Berg', roles: ['user'] })
    expect(state.saved).toEqual([])
  })

  it('gives an account without a name the one it signs in with', async () => {
    state.account = { id: 'a1', firstName: null, lastName: null }
    const session = await sessionFromIdToken('id')
    expect(state.saved).toEqual([{ firstName: 'Jan', lastName: 'van der Berg' }])
    expect(session).toMatchObject({ acc: 'a1', firstName: 'Jan', lastName: 'van der Berg' })
  })

  it('leaves a name on the account alone, even half of one', async () => {
    for (const account of [
      { id: 'a1', firstName: 'Johannes', lastName: 'Berg' },
      { id: 'a1', firstName: 'JJ', lastName: null },
      { id: 'a1', firstName: '', lastName: 'Berg' },
    ]) {
      state.account = account
      expect(await sessionFromIdToken('id')).toMatchObject({
        firstName: account.firstName,
        lastName: account.lastName ?? '',
      })
    }
    expect(state.saved).toEqual([])
  })

  it('writes nothing when the token brings no name', async () => {
    state.account = { id: 'a1', firstName: null, lastName: null }
    state.claim = { sub: 'u1', email: 'jan@acme.com' }
    expect(await sessionFromIdToken('id')).toMatchObject({ firstName: '', lastName: '' })
    expect(state.saved).toEqual([])
  })

  it('signs the person in when the name cannot be saved, and keeps the name out of the log', async () => {
    state.account = { id: 'a1', firstName: null, lastName: null }
    const refused = Object.assign(new Error('value too long for type character varying(20)'), { code: '22001' })
    state.save = async () => {
      // As Drizzle throws it: the message repeats the statement's values.
      throw new DrizzleQueryError('update "accounts" set …', ['Jan', 'van der Berg', 'a1'], refused)
    }
    expect(await sessionFromIdToken('id')).toMatchObject({ acc: 'a1', firstName: '', lastName: '' })
    const logged = vi.mocked(logger.warn).mock.calls.flat().join('\n')
    expect(logged).toContain("'a1' (22001)")
    expect(logged).not.toMatch(/Jan|Berg/)
  })

  it('signs the person in when the name was not saved after all', async () => {
    state.account = { id: 'a1', firstName: null, lastName: null }
    // Nothing updated: someone else's save got there first, or a policy hides the row.
    state.save = async () => []
    expect(await sessionFromIdToken('id')).toMatchObject({ acc: 'a1', firstName: '', lastName: '' })
  })
})
