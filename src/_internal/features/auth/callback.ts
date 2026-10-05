import { logger } from '@/app'
import { config } from '@/config'
import { WEB_LOGIN_CALLBACK_PATH } from '@/constants'
import { CallbackRequest, CallbackResponse, HttpResponse, HttpStatus } from '@/generated'
import { joinURL } from 'ufo'
import { createSessionExchangeToken, decodeAuthState, keepRefreshCookie, resolveLoginReturn } from './lib'
import { logSignInFailure, signInWithAuthorizationCode } from './lib/sign-in-with-code'

export default async (req: CallbackRequest): Promise<CallbackResponse> => {
  // Route back to the app that started login (carried in `state`), falling back to
  // homePageUrl. Guards against open redirects — see resolveLoginReturn. On one web address
  // (RFC 0117) the return carries the app's path, so the sign-in lands back in the app it started from.
  const { back, pkce } = decodeAuthState(req.params.state)
  const origin = resolveLoginReturn(back, config.homePageUrl, config.corsAllowedOrigins)
  const loginCallbackUrl = joinURL(origin, WEB_LOGIN_CALLBACK_PATH)

  if (pkce) {
    // PKCE: only the browser that started this login holds the code verifier, so it redeems the
    // code itself (POST /auth/session) after checking `state` against the one it stored. The code
    // is useless to anyone without that verifier.
    logger.info(`auth/callback: handing the authorization code back to ${origin}`)
    const params = new URLSearchParams({ code: req.params.code, state: req.params.state })
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl: `${loginCallbackUrl}?${params}` })
  }

  // Legacy flow, for web apps that predate PKCE: redeem the code here and hand the browser a
  // short-lived exchange token. Never log the `code` — it is a credential until redeemed.
  try {
    const { session, refreshToken } = await signInWithAuthorizationCode(req.params.code)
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
    return new HttpResponse(HttpStatus.INTERNAL_SERVER_ERROR, logSignInFailure('login callback', error))
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}
