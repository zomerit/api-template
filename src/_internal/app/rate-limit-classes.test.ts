import { describe, expect, it } from 'vitest'
import { resolveRouteClass } from './rate-limit-classes'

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
