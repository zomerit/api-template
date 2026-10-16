import { errors } from 'openid-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, RefreshRequest } from '@/generated'
import { sealRefreshToken } from './lib/refresh-cookie'
import { markPasswordRefreshToken } from './lib/native-sign-in'
import refresh from './refresh'

const cognito = vi.hoisted(() => ({
  calls: [] as { username: string; token: string }[],
  answer: async (): Promise<{ idToken: string; refreshToken?: string }> => ({ idToken: 'id' }),
}))
vi.mock('./lib/cognito-password', () => ({
  refreshWithPasswordFlow: async (username: string, token: string) => {
    cognito.calls.push({ username, token })
    return cognito.answer()
  },
}))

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

  describe('a password sign-in’s cookie (RFC 0135)', () => {
    const passwordCookie = () =>
      request(`session_refresh=${sealRefreshToken(markPasswordRefreshToken('uuid-1', 'pw-rt'), 'test-secret')}`)

    beforeEach(() => {
      cognito.calls = []
      cognito.answer = async () => ({ idToken: 'id' })
    })

    it('is refreshed through the password flow, not the token grant', async () => {
      const res = (await refresh(passwordCookie())) as HttpResponse
      expect(res.status).toBe(200)
      expect(cognito.calls).toEqual([{ username: 'uuid-1', token: 'pw-rt' }])
      expect(state.grants).toEqual([])
    })

    it('401s and clears the cookie when Cognito refuses it', async () => {
      cognito.answer = async () => {
        throw Object.assign(new Error('Refresh Token has expired'), { name: 'NotAuthorizedException' })
      }
      const res = (await refresh(passwordCookie())) as HttpResponse
      expect(res.status).toBe(401)
      expect(res.headers?.['Set-Cookie']).toContain('Max-Age=0')
    })

    it('503s and keeps the cookie when Cognito does not answer', async () => {
      cognito.answer = async () => {
        throw new Error('ECONNRESET')
      }
      const res = (await refresh(passwordCookie())) as HttpResponse
      expect(res.status).toBe(503)
    })
  })
})
