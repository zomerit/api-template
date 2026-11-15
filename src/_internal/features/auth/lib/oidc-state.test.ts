import { describe, expect, it } from 'vitest'
import {
  trustsLocalhostReturns,
  decodeAuthState,
  encodeAuthState,
  isValidCodeChallenge,
  resolveLoginOrigin,
  resolveLoginReturn,
} from './oidc-state'

describe('OIDC state', () => {
  it('round-trips the return origin and the PKCE mark', () => {
    expect(decodeAuthState(encodeAuthState('https://app.example.com/tasks', { pkce: true }))).toEqual({
      back: 'https://app.example.com/tasks',
      pkce: true,
      relogin: false,
    })
    expect(decodeAuthState(encodeAuthState(undefined, { pkce: true }))).toEqual({ pkce: true, relogin: false })
  })

  it('round-trips the mark of a login that logout started', () => {
    expect(decodeAuthState(encodeAuthState('https://app.example.com', { relogin: true }))).toEqual({
      back: 'https://app.example.com',
      pkce: false,
      relogin: true,
    })
  })

  // States minted before PKCE — `<nonce>` or `<nonce>.<back>` — still decode as the legacy flow.
  it('reads the legacy shapes as non-PKCE', () => {
    const withBack = encodeAuthState('https://app.example.com')
    expect(withBack.split('.')).toHaveLength(2)
    expect(decodeAuthState(withBack)).toEqual({
      back: 'https://app.example.com',
      pkce: false,
      relogin: false,
    })
    expect(decodeAuthState(encodeAuthState())).toEqual({ pkce: false, relogin: false })
  })

  it('accepts only RFC 7636 challenge characters and lengths', () => {
    expect(isValidCodeChallenge('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true)
    expect(isValidCodeChallenge('too-short')).toBe(false)
    expect(isValidCodeChallenge(`${'a'.repeat(42)}/`)).toBe(false)
  })
})

describe('resolveLoginReturn (RFC 0117 §7)', () => {
  const home = 'https://web.acme.sapilon.com'
  const allowed = 'https://web.acme.sapilon.com,https://app.example.com'

  it('keeps an app’s path on a trusted origin', () => {
    expect(resolveLoginReturn('https://web.acme.sapilon.com/studio/', home, allowed)).toBe(
      'https://web.acme.sapilon.com/studio/'
    )
    expect(resolveLoginReturn('https://app.example.com/back-office/', home, allowed)).toBe(
      'https://app.example.com/back-office/'
    )
  })

  it('behaves as before for a back without a path, or with the root', () => {
    expect(resolveLoginReturn('https://app.example.com', home, allowed)).toBe('https://app.example.com')
    expect(resolveLoginReturn('https://app.example.com/', home, allowed)).toBe('https://app.example.com')
    expect(resolveLoginReturn(undefined, home, allowed)).toBe(home)
  })

  it.each(['//evil.example.com/', '/a/b/', '/../', '/%2Fevil/', '/studio', '/Studio/', '/studio//', '/a.b/'])(
    'drops the unsafe path %s and keeps the trusted origin',
    (path) => {
      expect(resolveLoginReturn(`https://web.acme.sapilon.com${path}`, home, allowed)).toBe(
        'https://web.acme.sapilon.com'
      )
    }
  )

  it('sends an untrusted origin home, whatever its path', () => {
    expect(resolveLoginReturn('https://evil.example.com/studio/', home, allowed)).toBe(home)
    expect(resolveLoginReturn('not a url', home, allowed)).toBe(home)
  })

  // RFC 0149 §7 — a laptop's return is a laptop api's to trust, never a server's.
  it('trusts a localhost origin, with its path, only when allowed', () => {
    const local = 'http://localhost:5175/studio/'
    expect(resolveLoginReturn(local, home, allowed, { allowLocalhost: true })).toBe(local)
    expect(resolveLoginReturn(local, home, allowed)).toBe(home)
    expect(resolveLoginReturn('http://127.0.0.1:5173', home, allowed)).toBe(home)
    expect(resolveLoginOrigin(local, home, allowed)).toBe(home)
    expect(resolveLoginOrigin(local, home, allowed, { allowLocalhost: true })).toBe('http://localhost:5175')
  })

  it('keeps the old name, which answers the origin alone', () => {
    expect(resolveLoginOrigin('https://web.acme.sapilon.com/studio/', home, allowed)).toBe(
      'https://web.acme.sapilon.com'
    )
    expect(resolveLoginOrigin('https://evil.example.com/studio/', home, allowed)).toBe(home)
  })
})

describe('trustsLocalhostReturns (RFC 0149 §7)', () => {
  it('trusts a laptop, a Build Server and a test run, whose apps sit on other localhost ports', () => {
    for (const env of ['dev', 'development', 'test']) expect(trustsLocalhostReturns(env)).toBe(true)
  })

  it('never trusts a deployed api', () => {
    for (const env of ['prod', 'stage', 'preview', '']) expect(trustsLocalhostReturns(env)).toBe(false)
  })
})
