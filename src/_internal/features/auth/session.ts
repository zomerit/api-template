import { logger } from '@/app'
import { HttpResponse, HttpStatus, SessionRequest, SessionResponse } from '@/generated'
import { AccountSuspendedError } from '@internal/features/access/errors'
import { activeServices } from '@internal/features/services'
import { keepRefreshCookie, signSessionToken, verifySessionExchangeToken } from './lib'
import { logSignInFailure, signInWithAuthorizationCode } from './lib/sign-in-with-code'

export default async (req: SessionRequest): Promise<SessionResponse> => {
  const { sid, code, codeVerifier } = req.body

  // PKCE: the browser redeems the authorization code with the verifier only it holds.
  if (code || codeVerifier) {
    if (!code || !codeVerifier) {
      return new HttpResponse(HttpStatus.BAD_REQUEST, 'Both code and codeVerifier are required')
    }
    try {
      const { session, refreshToken } = await signInWithAuthorizationCode(code, codeVerifier)
      // The refresh cookie keeps the user signed in past this session (RFC 0103).
      return new HttpResponse(HttpStatus.OK, {
        body: { token: signSessionToken(session), services: activeServices() },
        headers: keepRefreshCookie(refreshToken, req.headers),
      })
    } catch (error) {
      if (error instanceof AccountSuspendedError) return new HttpResponse(HttpStatus.FORBIDDEN, error.message)
      logSignInFailure('auth/session', error)
      // A spent, expired or foreign code, or a verifier that does not match — sign in again.
      return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Sign-in could not be completed. Please try again.')
    }
  }

  // Legacy: `sid` is a short-lived signed exchange token minted by the login callback —
  // stateless, so this request may land on any process/container. It sets no refresh cookie:
  // the callback did, when it was on this origin (RFC 0103 §5.2).
  const session = sid ? verifySessionExchangeToken(sid) : null

  if (!session) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session not found')
  }

  // Check if session is expired
  if (new Date().getTime() > session.expiresAt) {
    logger.debug(`Session expired: ${session.sid}`)
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session expired')
  }

  return { token: signSessionToken(session), services: activeServices() }
}
