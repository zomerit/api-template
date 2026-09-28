import { describe, expect, it, vi } from 'vitest'
import { createSession, createSessionExchangeToken, verifySessionExchangeToken } from './create-session'

vi.mock('@/app', () => ({ logger: { debug: vi.fn() } }))
vi.mock('@/config', () => ({ config: { authTokenSecret: 'test-secret', auth: { sessionTtlSeconds: 60 } } }))

const session = createSession({
  acc: 'a1',
  sub: 'u1',
  email: 'user@example.com',
  firstName: '',
  lastName: '',
  roles: [],
})

describe('session exchange tokens', () => {
  it('round-trips the session alone', () => {
    expect(verifySessionExchangeToken(createSessionExchangeToken(session))).toEqual({ session })
  })

  // RFC 0103 §5.2 — the legacy callback carries the sealed refresh token to /auth/session.
  it('carries a sealed refresh token beside the session, not inside it', () => {
    expect(verifySessionExchangeToken(createSessionExchangeToken(session, 'sealed'))).toEqual({
      session,
      sealedRefresh: 'sealed',
    })
  })

  it('refuses a forged token', () => {
    expect(verifySessionExchangeToken('not-a-token')).toBeNull()
  })
})
