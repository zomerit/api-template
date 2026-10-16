import { logger } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, RefreshRequest, RefreshResponse } from '@/generated'
import { AccountSuspendedError } from '@internal/features/access/errors'
import { activeServices } from '@internal/features/services'
import { errors } from 'openid-client'
import { clearRefreshCookie, keepRefreshCookie, openRefreshToken, readRefreshCookie, signSessionToken } from './lib'
import { refreshWithPasswordFlow } from './lib/cognito-password'
import { markPasswordRefreshToken, readPasswordRefreshToken } from './lib/native-sign-in'
import { sessionFromIdToken } from './lib/sign-in-with-code'

/**
 * Trades the refresh cookie for a new session token, so a lapsed session doesn't send the user
 * back to the sign-in page (RFC 0103 §5.3). The identity provider checks the refresh token each
 * time — a disabled user or a global sign-out is refused here.
 */
export default async (req: RefreshRequest): Promise<RefreshResponse> => {
  const oidc = config.oidc
  if (!oidc) {
    return new HttpResponse(
      HttpStatus.SERVICE_UNAVAILABLE,
      'OIDC is not configured on this API — there is no session to refresh.'
    )
  }

  const sealed = readRefreshCookie(req.headers)
  if (!sealed) return new HttpResponse(HttpStatus.UNAUTHORIZED, 'No session to refresh')

  // Sealed under another secret (rotated) or tampered with — it can never work, so drop it.
  const refreshToken = openRefreshToken(sealed)
  if (!refreshToken) return refused(req, 'Session cannot be refreshed')

  // RFC 0135 §5.3 — the iOS app's password sign-in got its refresh token from `InitiateAuth`, and
  // the cookie says so; it is redeemed the same way it was issued.
  const passwordFlow = readPasswordRefreshToken(refreshToken)

  try {
    const tokens = passwordFlow
      ? await refreshFromPasswordFlow(passwordFlow)
      : await oidc.client.grant({ grant_type: 'refresh_token', refresh_token: refreshToken })
    if (!tokens.id_token) return refused(req, 'The identity provider returned no id token')

    const session = await sessionFromIdToken(tokens.id_token)
    logger.info(`SIGNIN: Session refreshed for '${session.email}'.`)
    return new HttpResponse(HttpStatus.OK, {
      body: { token: signSessionToken(session), services: activeServices() },
      // Only a provider that rotates refresh tokens returns a new one; otherwise the cookie stands.
      headers: keepRefreshCookie(tokens.refresh_token, req.headers),
    })
  } catch (error) {
    if (passwordFlow && isCognitoRefusal(error)) {
      logger.info(`auth/refresh: refused by the identity provider (${(error as Error).name})`)
      return refused(req, 'Session expired — please sign in again')
    }
    // RFC 0124 §8.3 — a suspended person ends here, at the next refresh.
    if (error instanceof AccountSuspendedError) {
      return new HttpResponse(HttpStatus.FORBIDDEN, {
        body: error.message,
        headers: clearRefreshCookie(req.headers),
      })
    }
    // The provider answered with an error — expired, revoked, user disabled: sign in again.
    if (error instanceof errors.OPError) {
      logger.info(`auth/refresh: refused by the identity provider (${error.error})`)
      return refused(req, 'Session expired — please sign in again')
    }
    // The provider didn't answer. Keep the cookie: a blip must not end a month-long sign-in.
    logger.warn(`auth/refresh: identity provider unavailable: ${(error as Error)?.message}`)
    return new HttpResponse(HttpStatus.SERVICE_UNAVAILABLE, 'Sign-in service unavailable — please try again')
  }
}

/** A 401 that also drops the refresh cookie — it will never work again. */
function refused(req: RefreshRequest, message: string): RefreshResponse {
  return new HttpResponse(HttpStatus.UNAUTHORIZED, { body: message, headers: clearRefreshCookie(req.headers) })
}

/** A password-flow refresh, shaped like the token grant's answer (a rotated token re-marked). */
async function refreshFromPasswordFlow(flow: { username: string; refreshToken: string }) {
  const { idToken, refreshToken } = await refreshWithPasswordFlow(flow.username, flow.refreshToken)
  return {
    id_token: idToken,
    refresh_token: refreshToken ? markPasswordRefreshToken(flow.username, refreshToken) : undefined,
  }
}

/** Cognito said no (expired, revoked, disabled) — as opposed to not answering. */
function isCognitoRefusal(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? ''
  return name === 'NotAuthorizedException' || name === 'UserNotFoundException' || name === 'InvalidParameterException'
}
