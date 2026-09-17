import { describe, expect, it } from 'vitest'
import { resolveRouteClass } from './rate-limit-classes'

describe('resolveRouteClass', () => {
  it('classifies /auth/* paths as auth regardless of security requirements', () => {
    expect(resolveRouteClass('/auth/login', undefined)).toBe('auth')
    expect(resolveRouteClass('/auth/refresh', { security: [{ bearerAuth: [] }] })).toBe('auth')
  })

  it('classifies the served /api/auth/* paths as auth', () => {
    expect(resolveRouteClass('/api/auth/callback', { security: [] })).toBe('auth')
    expect(resolveRouteClass('/api/auth/logout', { security: [{ bearerAuth: [] }] })).toBe('auth')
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
