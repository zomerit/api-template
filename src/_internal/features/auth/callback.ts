import { logger } from '@/app'
import { config } from '@/config'
import { WEB_LOGIN_CALLBACK_PATH } from '@/constants'
import { CallbackRequest, CallbackResponse, HttpResponse, HttpStatus } from '@/generated'
import { AccountSuspendedError } from '@internal/features/access/errors'
import { trimTrailing } from '@internal/utils/trim-trailing'
import { joinURL } from 'ufo'
import {
  createSessionExchangeToken,
  decodeAuthState,
  keepRefreshCookie,
  resolveLoginReturn,
  trustsLocalhostReturns,
} from './lib'
import { logSignInFailure, signInWithAuthorizationCode } from './lib/sign-in-with-code'

export default async (req: CallbackRequest): Promise<CallbackResponse> => {
  // Route back to the app that started login (carried in `state`), falling back to
  // homePageUrl. Guards against open redirects — see resolveLoginReturn. On one web address
  // (RFC 0117) the return carries the app's path, so the sign-in lands back in the app it started from.
  const { back, pkce, relogin } = decodeAuthState(req.params.state ?? '')
  const origin = resolveLoginReturn(back, config.homePageUrl, config.corsAllowedOrigins, {
    allowLocalhost: trustsLocalhostReturns(config.env),
  })
  const loginCallbackUrl = joinURL(origin, WEB_LOGIN_CALLBACK_PATH)

  // RFC 9207 — a provider that names itself (Keycloak, Entra ID) must be the one configured: a
  // response from another provider is never redeemed or handed on. Cognito sends no `iss`.
  if (req.params.iss && !sameIssuer(req.params.iss, config.oidc?.issuer)) {
    logger.warn(`auth/callback: refused a response from issuer ${req.params.iss.slice(0, 200)}`)
    const params = new URLSearchParams({ error: 'invalid_issuer' })
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl: `${loginCallbackUrl}?${params}` })
  }

  // The provider turned the sign-in away (RFC 0121 §9: an invite-only app refusing a Google account
  // nobody invited) — hand the reason to the app, which shows it, instead of failing validation here.
  const code = req.params.code
  if (!code) {
    const error = (req.params.error || 'sign_in_failed').slice(0, 64)
    logger.info(`auth/callback: the provider refused the sign-in (${error}), returning to ${origin}`)
    const params = new URLSearchParams({ error })
    if (req.params.error_description) params.set('error_description', req.params.error_description.slice(0, 300))
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl: `${loginCallbackUrl}?${params}` })
  }

  if (relogin) {
    // Logout sent the browser to the provider's sign-in page, so no tab holds a verifier for this
    // code. Redeeming it here would sign in without PKCE, and the refresh cookie could only be set
    // on this api's own origin, not the app's — the next reload would sign the person out again.
    // Leave the code unused: the app, booting with no session, starts its own sign-in, which the
    // provider passes straight through because the person has just signed in there.
    logger.info(`auth/callback: sign-in after logout, returning to ${origin} to finish it`)
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl: origin })
  }

  if (pkce) {
    // PKCE: only the browser that started this login holds the code verifier, so it redeems the
    // code itself (POST /auth/session) after checking `state` against the one it stored. The code
    // is useless to anyone without that verifier.
    logger.info(`auth/callback: handing the authorization code back to ${origin}`)
    const params = new URLSearchParams({ code, state: req.params.state ?? '' })
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl: `${loginCallbackUrl}?${params}` })
  }

  // Legacy flow, for web apps that predate PKCE: redeem the code here and hand the browser a
  // short-lived exchange token. Never log the `code` — it is a credential until redeemed.
  try {
    const { session, refreshToken } = await signInWithAuthorizationCode(code)
    const sid = createSessionExchangeToken(session)
    const redirectUrl = `${loginCallbackUrl}?${new URLSearchParams({ sid })}`
    // RFC 0103 §5.2 — the refresh cookie belongs to the app's origin. This callback is on the home
    // app's, so a sign-in returning there gets it now; one returning to another app keeps its session
    // alone, and that app's next sign-in (PKCE) sets it. Never in the URL: a published server's
    // firewall refuses the 2 KB+ query string, and a URL is logged everywhere it goes.
    const headers = sameOrigin(origin, config.homePageUrl) ? keepRefreshCookie(refreshToken, req.headers) : undefined
    // The redirect carries the exchange token (`sid`), which buys a bearer token — log the origin only.
    logger.info(`auth/callback: redirecting to ${origin}`)
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl, headers })
  } catch (error) {
    if (error instanceof AccountSuspendedError) return new HttpResponse(HttpStatus.FORBIDDEN, error.message)
    return new HttpResponse(HttpStatus.INTERNAL_SERVER_ERROR, logSignInFailure('login callback', error))
  }
}

/** Issuer identifiers compare as strings (RFC 9207 §2.4), give or take a trailing slash. */
function sameIssuer(sent: string, configured: string | undefined): boolean {
  return configured !== undefined && trimTrailing(sent, '/') === trimTrailing(configured, '/')
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}
