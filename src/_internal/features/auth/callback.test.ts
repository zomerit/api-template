import { describe, expect, it, vi } from 'vitest'
import { CallbackRequest, HttpResponse } from '@/generated'
import callback from './callback'
import { encodeAuthState } from './lib'
import { signInWithAuthorizationCode } from './lib/sign-in-with-code'

vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/config', () => ({
  config: {
    homePageUrl: 'https://web.acme.com',
    corsAllowedOrigins: 'https://web.acme.com,https://app.acme.com',
    oidc: { issuer: 'https://idp.acme.com/realms/acme' },
  },
}))
vi.mock('./lib/sign-in-with-code', () => ({
  signInWithAuthorizationCode: vi.fn(),
  logSignInFailure: vi.fn(() => 'failed'),
}))

function request(params: Record<string, string>): CallbackRequest {
  return { params, headers: {} } as unknown as CallbackRequest
}

function redirectOf(res: unknown): URL {
  expect(res).toBeInstanceOf(HttpResponse)
  return new URL((res as HttpResponse).redirectUrl!)
}

describe('GET /auth/callback', () => {
  // RFC 0121 §9 — an invite-only pool's Pre sign-up trigger refused a federated sign-up.
  it('hands a refused sign-in back to the app with the reason, instead of failing validation', async () => {
    const res = await callback(
      request({
        error: 'invalid_request',
        error_description: 'PreSignUp failed with error Sign-up is by invitation only. ',
        state: 'abc',
      })
    )
    const url = redirectOf(res)
    expect(url.origin + url.pathname).toBe('https://web.acme.com/login-callback')
    expect(url.searchParams.get('error')).toBe('invalid_request')
    expect(url.searchParams.get('error_description')).toBe(
      'PreSignUp failed with error Sign-up is by invitation only. '
    )
    expect(url.searchParams.has('code')).toBe(false)
  })

  it('still returns to the app when the refusal carries no state', async () => {
    const url = redirectOf(await callback(request({ error: 'access_denied' })))
    expect(url.origin).toBe('https://web.acme.com')
    expect(url.searchParams.get('error')).toBe('access_denied')
  })

  // Logout hands the browser to the provider's sign-in page; nothing there holds a PKCE verifier.
  it('returns a sign-in that logout started to the app without redeeming its code', async () => {
    const state = encodeAuthState('https://app.acme.com', { relogin: true })
    const url = redirectOf(await callback(request({ code: 'c0de', state })))
    expect(url.href).toBe('https://app.acme.com/')
    expect(signInWithAuthorizationCode).not.toHaveBeenCalled()
  })

  it('hands a PKCE code back to the app that started the sign-in', async () => {
    const state = encodeAuthState('https://app.acme.com', { pkce: true })
    const url = redirectOf(await callback(request({ code: 'c0de', state })))
    expect(url.origin + url.pathname).toBe('https://app.acme.com/login-callback')
    expect(url.searchParams.get('code')).toBe('c0de')
    expect(signInWithAuthorizationCode).not.toHaveBeenCalled()
  })

  // RFC 9207 — Keycloak and Entra ID name themselves in the response; Cognito does not.
  it('hands on a code whose iss is the configured issuer', async () => {
    const state = encodeAuthState('https://app.acme.com', { pkce: true })
    const url = redirectOf(
      await callback(request({ code: 'c0de', state, iss: 'https://idp.acme.com/realms/acme/', session_state: 's1' }))
    )
    expect(url.searchParams.get('code')).toBe('c0de')
  })

  it('refuses a response another issuer sent, without handing on its code', async () => {
    const state = encodeAuthState('https://app.acme.com', { pkce: true })
    const url = redirectOf(await callback(request({ code: 'c0de', state, iss: 'https://idp.evil.test' })))
    expect(url.origin + url.pathname).toBe('https://app.acme.com/login-callback')
    expect(url.searchParams.get('error')).toBe('invalid_issuer')
    expect(url.searchParams.has('code')).toBe(false)
    expect(signInWithAuthorizationCode).not.toHaveBeenCalled()
  })
})
