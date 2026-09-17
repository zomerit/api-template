import jwt from 'jsonwebtoken'
import { describe, expect, it } from 'vitest'
import type { UserSession } from '@/generated'
import { signSessionToken, verifySessionToken } from './session-token'

const SECRET = 'test-secret'

function session(expiresAt: number): UserSession {
  return {
    sid: 's1',
    acc: 'a1',
    sub: 'a1',
    email: 'user@example.com',
    firstName: 'Test',
    lastName: 'User',
    roles: [],
    createdAt: Date.now(),
    expiresAt,
  }
}

describe('session tokens', () => {
  it('round-trips a live session and stamps `exp` from `expiresAt`', () => {
    const expiresAt = Date.now() + 60_000
    const token = signSessionToken(session(expiresAt), SECRET)

    expect(verifySessionToken(token, SECRET)?.email).toBe('user@example.com')
    expect((jwt.decode(token) as { exp: number }).exp).toBe(Math.floor(expiresAt / 1000))
  })

  it('refuses an expired session', () => {
    const token = signSessionToken(session(Date.now() - 1_000), SECRET)
    expect(verifySessionToken(token, SECRET)).toBeNull()
  })

  // Tokens signed before sessions carried `exp` must still stop at their `expiresAt`.
  it('refuses a legacy token (no `exp`) once its `expiresAt` has passed', () => {
    const legacy = jwt.sign(session(Date.now() - 1_000), SECRET)
    expect(verifySessionToken(legacy, SECRET)).toBeNull()

    const live = jwt.sign(session(Date.now() + 60_000), SECRET)
    expect(verifySessionToken(live, SECRET)?.sid).toBe('s1')
  })

  it('refuses a token signed with another secret or algorithm', () => {
    const token = signSessionToken(session(Date.now() + 60_000), 'other-secret')
    expect(verifySessionToken(token, SECRET)).toBeNull()

    const unsigned = jwt.sign(session(Date.now() + 60_000), '', { algorithm: 'none' })
    expect(verifySessionToken(unsigned, SECRET)).toBeNull()
  })
})
