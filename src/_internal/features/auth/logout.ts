import { logger } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, LogoutRequest, LogoutResponse } from '@/generated'
import {
  clearRefreshCookie,
  encodeAuthState,
  openRefreshToken,
  readRefreshCookie,
  resolveLoginOrigin,
  trustsLocalhostReturns,
} from './lib'
import { readPasswordRefreshToken } from './lib/native-sign-in'

export default async (req: LogoutRequest): Promise<LogoutResponse> => {
  // Sessions are stateless (signed tokens) — there is no server-side session to
  // invalidate; the bearer token simply expires. Logout means ending the OIDC
  // session, dropping the refresh cookie (revoking its token), and dropping the token client-side.
  logger.info(`Logout requested for user ${req.user.email} (sid: ${req.user.sid})`)

  // OIDC may be unconfigured — a preview sandbox, a local checkout running the dev bypass.
  // There is no provider session to end there, so answer a structured 503 the caller can
  // shrug off rather than throwing a 500; it drops its own token either way.
  const oidc = config.oidc
  if (!oidc) {
    logger.warn('Logout requested but OIDC is not configured')
    return new HttpResponse(HttpStatus.SERVICE_UNAVAILABLE, {
      body: 'OIDC is not configured on this API — there is no provider session to end.',
      headers: clearRefreshCookie(req.headers),
    })
  }

  await revokeRefreshToken(req)

  // Come back to the app the user logged out *from*, not to the single homePageUrl: an app
  // served from its own domain would otherwise be dropped on the platform host after signing
  // back in. That return trip rides in `state` — /auth/callback resolves it — not in
  // `redirect_uri`. resolveLoginOrigin guards the header against open redirects.
  const origin = resolveLoginOrigin(requestOrigin(req), config.homePageUrl, config.corsAllowedOrigins, {
    allowLocalhost: trustsLocalhostReturns(config.env),
  })

  try {
    // Cognito's end-session endpoint takes the *sign-in* parameters: it clears its session
    // cookie and hands the browser straight on to the hosted sign-in page — which is exactly
    // what "log off" should do. (`logout_uri` is the alternative, but it is validated against
    // the app client's sign-out URL list, which holds callback URLs, not app origins.)
    // `post_logout_redirect_uri` is there for a standards-compliant provider, which would
    // honour it instead and let the app's own boot restart the login.
    const url = oidc.client.endSessionUrl({
      // The one registered sign-in callback, exactly as /auth/authorize-url uses it. Deriving a
      // per-origin callback here instead would hand one app client two different redirect_uris:
      // the provider refuses the sign-in that follows, and the token grant — which always
      // redeems with `loginCallbackUrl` — could not match it either (RFC 6749 §4.1.3).
      redirect_uri: oidc.loginCallbackUrl,
      response_type: 'code',
      scope: oidc.scopes,
      // No browser holds a code verifier for this login — the provider's redirect starts it — so
      // /auth/callback doesn't redeem the code: it returns the browser to the app, whose own
      // sign-in (PKCE, refresh cookie on the app's origin) then goes through without a prompt.
      state: encodeAuthState(origin, { relogin: true }),
      post_logout_redirect_uri: origin,
    })

    logger.info(`OIDC logout URL generated, returning to ${origin}`)
    return new HttpResponse(HttpStatus.OK, { body: { redirectUrl: url }, headers: clearRefreshCookie(req.headers) })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error(`Failed to generate OIDC end session URL: ${message}`)
    throw new Error(`Failed to generate logout URL: ${message}`)
  }
}

/**
 * Revokes the refresh cookie's token at the provider (RFC 0103 §5.5), so a copy of the cookie
 * can't outlive the sign-out. Best-effort: a failed revoke must not block signing out.
 */
async function revokeRefreshToken(req: LogoutRequest): Promise<void> {
  const sealed = readRefreshCookie(req.headers)
  const opened = sealed && openRefreshToken(sealed)
  if (!opened || !config.oidc) return
  // A password sign-in's token is marked (RFC 0135 §5.3); the provider revokes the token itself.
  const refreshToken = readPasswordRefreshToken(opened)?.refreshToken ?? opened
  try {
    await config.oidc.client.revoke(refreshToken, 'refresh_token')
  } catch (error) {
    logger.warn(`Logout: could not revoke the refresh token: ${(error as Error)?.message}`)
  }
}

/** The browser's own origin — sent on every cross- *and* same-origin POST; `referer` as a fallback. */
function requestOrigin(req: LogoutRequest): string | undefined {
  const header = req.headers.origin ?? req.headers.referer
  return Array.isArray(header) ? header[0] : header
}
