import { describe, expect, it, vi } from 'vitest'
import {
  clearRefreshCookie,
  isSecureRequest,
  keepRefreshCookie,
  openRefreshToken,
  readRefreshCookie,
  sealRefreshToken,
} from './refresh-cookie'

const state = vi.hoisted(() => ({ refreshTtlSeconds: 2592000 }))

vi.mock('@/config', () => ({
  get config() {
    return { authTokenSecret: 'test-secret', auth: { refreshTtlSeconds: state.refreshTtlSeconds } }
  },
}))

describe('refresh token sealing', () => {
  it('round-trips, and never shows the token in the sealed value', () => {
    const sealed = sealRefreshToken('provider-refresh-token')
    expect(sealed).not.toContain('provider-refresh-token')
    expect(openRefreshToken(sealed)).toBe('provider-refresh-token')
  })

  it('refuses a value sealed under another secret', () => {
    expect(openRefreshToken(sealRefreshToken('rt', 'other-secret'))).toBeNull()
  })

  it('refuses a tampered or malformed value', () => {
    const [iv, tag, ciphertext] = sealRefreshToken('rt').split('.')
    const flipped = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1)
    expect(openRefreshToken([iv, tag, flipped].join('.'))).toBeNull()
    expect(openRefreshToken('garbage')).toBeNull()
    expect(openRefreshToken('')).toBeNull()
  })
})

describe('the refresh cookie', () => {
  it('is read from among other cookies', () => {
    expect(readRefreshCookie({ cookie: 'a=1; session_refresh=abc.def.ghi; b=2' })).toBe('abc.def.ghi')
    expect(readRefreshCookie({ cookie: 'a=1' })).toBeUndefined()
    expect(readRefreshCookie({})).toBeUndefined()
  })

  it('is HttpOnly, SameSite=Strict, scoped to the auth routes, and lives for the refresh TTL', () => {
    const header = keepRefreshCookie('rt', { origin: 'https://app.example.com' })?.['Set-Cookie'] ?? ''
    expect(header).toMatch(/^session_refresh=[\w-]+\.[\w-]+\.[\w-]+; /)
    expect(header).toContain('Path=/api/auth')
    expect(header).toContain('HttpOnly')
    expect(header).toContain('SameSite=Strict')
    expect(header).toContain('Max-Age=2592000')
    expect(header).toContain('Secure')
    expect(openRefreshToken(readRefreshCookie({ cookie: header.split(';')[0] }) ?? '')).toBe('rt')
  })

  it('is not set when there is no refresh token, or refresh is turned off', () => {
    expect(keepRefreshCookie(undefined, {})).toBeUndefined()
    state.refreshTtlSeconds = 0
    expect(keepRefreshCookie('rt', {})).toBeUndefined()
    state.refreshTtlSeconds = 2592000
  })

  it('is cleared with Max-Age=0 on the same path', () => {
    const header = clearRefreshCookie({})['Set-Cookie']
    expect(header).toMatch(/^session_refresh=; Path=\/api\/auth; .*Max-Age=0/)
  })

  it('is Secure unless the page is served over plain http', () => {
    expect(isSecureRequest({ origin: 'http://localhost:5173' })).toBe(false)
    expect(isSecureRequest({ referer: 'http://localhost:5173/x' })).toBe(false)
    expect(isSecureRequest({ origin: 'https://app.example.com' })).toBe(true)
    expect(isSecureRequest({})).toBe(true)
  })
})
