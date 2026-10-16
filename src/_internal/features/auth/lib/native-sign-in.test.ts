import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerOutcome,
  clientIp,
  failure,
  guardAuthPost,
  isEmail,
  markPasswordRefreshToken,
  overEmailLimit,
  readPasswordRefreshToken,
  resetEmailLimit,
} from './native-sign-in'
import { openRefreshToken } from './refresh-cookie'
import { AuthRouteError } from './cognito-password'
import { AccountSuspendedError } from '@internal/features/access/errors'

vi.mock('@/config', () => ({
  config: {
    authTokenSecret: 'test-secret',
    auth: { refreshTtlSeconds: 100 },
    homePageUrl: 'https://web.acme.com/',
    corsAllowedOrigins: 'https://app.acme.com,https://other.acme.com',
  },
}))

const json = { 'content-type': 'application/json' }

describe('native sign-in helpers', () => {
  beforeEach(() => resetEmailLimit())

  it('marks a password-flow refresh token and reads it back', () => {
    const marked = markPasswordRefreshToken('uuid:1', 'rt.with:colons')
    expect(readPasswordRefreshToken(marked)).toEqual({ username: 'uuid:1', refreshToken: 'rt.with:colons' })
    expect(readPasswordRefreshToken('eyJ-hosted-token')).toBeNull()
  })

  it('refuses a body that is not JSON, and a browser origin that is not the app’s', () => {
    expect(guardAuthPost({ 'content-type': 'application/x-www-form-urlencoded' })).toMatchObject({ status: 415 })
    expect(guardAuthPost({ ...json, origin: 'https://evil.example' })).toMatchObject({ status: 403 })
    expect(guardAuthPost({ ...json, origin: 'https://web.acme.com' })).toBeNull()
    expect(guardAuthPost({ ...json, origin: 'https://app.acme.com' })).toBeNull()
    expect(guardAuthPost(json)).toBeNull()
  })

  it('takes the first forwarded hop as the person’s address', () => {
    expect(clientIp({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' })).toBe('9.9.9.9')
    expect(clientIp({})).toBeUndefined()
  })

  it('brakes a sixth attempt on one email within a minute', () => {
    for (let i = 0; i < 5; i++) expect(overEmailLimit('A@b.co', 1000 + i)).toBe(false)
    expect(overEmailLimit('a@b.co', 2000)).toBe(true)
    expect(overEmailLimit('a@b.co', 70_000)).toBe(false)
  })

  it('checks emails in linear time', () => {
    expect(isEmail('jane@acme.com')).toBe(true)
    expect(isEmail('jane@acme')).toBe(false)
    expect(isEmail(`${'a'.repeat(250)}@acme.com`)).toBe(false)
  })

  it('answers a signed-in outcome with the cookie and no token', async () => {
    const res = await answerOutcome(
      { kind: 'tokens', idToken: 'id', refreshToken: 'rt', username: 'u1' },
      { origin: 'https://web.acme.com' },
      async () => ({})
    )
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'signed-in' })
    const cookie = res.headers?.['Set-Cookie'] ?? ''
    expect(cookie).toContain('HttpOnly')
    const sealed = cookie.split(';')[0].split('=')[1]
    expect(readPasswordRefreshToken(openRefreshToken(sealed, 'test-secret') ?? '')).toEqual({
      username: 'u1',
      refreshToken: 'rt',
    })
  })

  it('passes challenges on', async () => {
    const res = await answerOutcome({ kind: 'new-password', session: 's' }, {}, async () => ({}))
    expect(res.body).toEqual({ status: 'new-password-required', challenge: 's' })
  })

  it('shapes failures as { code, message }', () => {
    expect(failure(new AuthRouteError('invalid-credentials', 401, 'nope'))).toMatchObject({
      status: 401,
      body: { code: 'invalid-credentials', message: 'nope' },
    })
    expect(failure(new AccountSuspendedError())).toMatchObject({ status: 403, body: { code: 'suspended' } })
  })
})
