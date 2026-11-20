import type { UserSession } from '@/generated'
import { signSessionToken } from '@internal/features/auth/lib/session-token'
import type { Request } from 'express'
import { describe, expect, it } from 'vitest'
import { authedRateLimitKey, resolveRouteClass } from './rate-limit-classes'

const SECRET = 'test-secret'

function tokenFor(accountId: string, secret = SECRET, expiresAt = Date.now() + 60_000): string {
  const session: UserSession = {
    sid: `s-${accountId}`,
    acc: accountId,
    sub: accountId,
    email: `${accountId}@example.com`,
    firstName: 'Test',
    lastName: 'User',
    roles: [],
    createdAt: Date.now(),
    expiresAt,
  }
  return signSessionToken(session, secret)
}

function request(ip: string, authorization?: string): Request {
  return { ip, headers: authorization ? { authorization } : {} } as Request
}

describe('resolveRouteClass', () => {
  it('classifies /auth/* paths as auth regardless of security requirements', () => {
    expect(resolveRouteClass('/auth/password', undefined)).toBe('auth')
    expect(resolveRouteClass('/auth/session', { security: [{ bearerAuth: [] }] })).toBe('auth')
  })

  it('classifies the served /api/auth/* paths as auth', () => {
    expect(resolveRouteClass('/api/auth/sign-up', { security: [] })).toBe('auth')
    expect(resolveRouteClass('/api/auth/password/reset', { security: [] })).toBe('auth')
    expect(resolveRouteClass('/api/auth/sign-up/confirm', { security: [] })).toBe('auth')
  })

  it('keeps the auth routes that take nothing guessable out of the auth limit', () => {
    // A few log-outs and log-ins used to spend the whole auth budget on these and 429 the login page.
    for (const path of ['authorize-url', 'callback', 'methods', 'logout', 'refresh']) {
      expect(resolveRouteClass(`/api/auth/${path}`, { security: [] })).toBe('public')
      expect(resolveRouteClass(`/auth/${path}`, undefined)).toBe('public')
    }
    expect(resolveRouteClass('/api/auth/logout', { security: [{ bearerAuth: [] }] })).toBe('public')
    expect(resolveRouteClass('/api/auth/callbackx', { security: [] })).toBe('auth')
  })

  it('does not treat a path that merely starts with "auth" as an auth route', () => {
    expect(resolveRouteClass('/api/authors', { security: [] })).toBe('public')
  })

  it('classifies routes requiring bearerAuth as authed', () => {
    expect(resolveRouteClass('/projects', { security: [{ bearerAuth: [] }] })).toBe('authed')
  })

  it('classifies routes with no security requirement as public', () => {
    expect(resolveRouteClass('/health', undefined)).toBe('public')
    expect(resolveRouteClass('/health', { security: [] })).toBe('public')
  })
})

describe('authedRateLimitKey', () => {
  it('counts a signed-in request against its account, not its IP', () => {
    const office = '203.0.113.7'
    const a = authedRateLimitKey(request(office, `Bearer ${tokenFor('acc-a')}`), SECRET)
    const b = authedRateLimitKey(request(office, `Bearer ${tokenFor('acc-b')}`), SECRET)
    expect(a).toBe('account:acc-a')
    expect(b).toBe('account:acc-b')
  })

  it('keeps one account on one budget across addresses', () => {
    const token = `Bearer ${tokenFor('acc-a')}`
    expect(authedRateLimitKey(request('203.0.113.7', token), SECRET)).toBe(
      authedRateLimitKey(request('198.51.100.2', token), SECRET)
    )
  })

  it('falls back to the IP for a missing, forged or expired token', () => {
    const ip = '203.0.113.7'
    expect(authedRateLimitKey(request(ip), SECRET)).toBe(ip)
    expect(authedRateLimitKey(request(ip, `Bearer ${tokenFor('acc-a', 'other-secret')}`), SECRET)).toBe(ip)
    expect(authedRateLimitKey(request(ip, `Bearer ${tokenFor('acc-a', SECRET, Date.now() - 1_000)}`), SECRET)).toBe(ip)
    expect(authedRateLimitKey(request(ip, 'Basic abc'), SECRET)).toBe(ip)
  })
})
