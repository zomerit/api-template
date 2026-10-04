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
  it('round-trips the session', () => {
    expect(verifySessionExchangeToken(createSessionExchangeToken(session))).toEqual(session)
  })

  // RFC 0103 §5.2 — it rides in a URL behind a firewall that refuses a query string over 2 KB.
  it("stays well under the firewall's 2 KB query string limit", () => {
    expect(new URLSearchParams({ sid: createSessionExchangeToken(session) }).toString().length).toBeLessThan(1024)
  })

  it('refuses a forged token', () => {
    expect(verifySessionExchangeToken('not-a-token')).toBeNull()
  })
})
