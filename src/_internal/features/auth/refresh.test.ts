import { errors } from 'openid-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, RefreshRequest } from '@/generated'
import { sealRefreshToken } from './lib/refresh-cookie'
import refresh from './refresh'

const state = vi.hoisted(() => ({
  oidc: undefined as undefined | { client: { grant: (body: unknown) => Promise<unknown> } },
  grants: [] as unknown[],
  grant: async (): Promise<unknown> => ({ id_token: 'id' }),
}))

vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/config', () => ({
  get config() {
    return { authTokenSecret: 'test-secret', auth: { refreshTtlSeconds: 100 }, oidc: state.oidc }
  },
}))
vi.mock('@internal/features/services', () => ({ activeServices: () => ['files', 'notifications'] }))
vi.mock('./lib/sign-in-with-code', () => ({
  sessionFromIdToken: async () => ({
    sid: 's1',
    acc: 'a1',
    sub: 'u1',
    email: 'user@example.com',
    firstName: '',
    lastName: '',
    roles: [],
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  }),
}))

function request(cookie?: string): RefreshRequest {
  return { headers: cookie ? { cookie } : {} } as RefreshRequest
}

const withCookie = (rt = 'provider-rt') => request(`session_refresh=${sealRefreshToken(rt, 'test-secret')}`)

describe('POST /auth/refresh', () => {
  beforeEach(() => {
    state.grants = []
    state.grant = async () => ({ id_token: 'id' })
    state.oidc = {
      client: {
        grant: (body) => {
          state.grants.push(body)
          return state.grant()
        },
      },
    }
  })

  it('trades the cookie for a new session token, keeping the cookie', async () => {
    const res = (await refresh(withCookie())) as HttpResponse
    expect(res.status).toBe(200)
    expect((res.body as { token: string }).token).toEqual(expect.any(String))
    expect(res.headers).toBeUndefined()
    expect(state.grants).toEqual([{ grant_type: 'refresh_token', refresh_token: 'provider-rt' }])
  })

  it('replaces the cookie when the provider rotated the refresh token', async () => {
    state.grant = async () => ({ id_token: 'id', refresh_token: 'rotated' })
    const res = (await refresh(withCookie())) as HttpResponse
    expect(res.headers?.['Set-Cookie']).toContain('Max-Age=100')
  })

  it('401s without a cookie, and never calls the provider', async () => {
    const res = (await refresh(request())) as HttpResponse
    expect(res.status).toBe(401)
    expect(state.grants).toEqual([])
  })

  it('401s and clears a cookie that does not open', async () => {
    const res = (await refresh(request('session_refresh=bogus'))) as HttpResponse
    expect(res.status).toBe(401)
    expect(res.headers?.['Set-Cookie']).toContain('Max-Age=0')
  })

  it('401s and clears the cookie when the provider refuses it', async () => {
    state.grant = async () => {
      throw new errors.OPError({ error: 'invalid_grant' })
    }
    const res = (await refresh(withCookie())) as HttpResponse
    expect(res.status).toBe(401)
    expect(res.headers?.['Set-Cookie']).toContain('Max-Age=0')
  })

  it('503s and keeps the cookie when the provider does not answer', async () => {
    state.grant = async () => {
      throw new Error('ECONNRESET')
    }
    const res = (await refresh(withCookie())) as HttpResponse
    expect(res.status).toBe(503)
    expect(res.headers).toBeUndefined()
  })

  it('503s when OIDC is not configured', async () => {
    state.oidc = undefined
    expect(((await refresh(withCookie())) as HttpResponse).status).toBe(503)
  })
})
