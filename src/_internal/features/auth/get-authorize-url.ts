import { logger } from '@/app'
import { config } from '@/config'
import { GetAuthorizeUrlRequest, GetAuthorizeUrlResponse, HttpResponse, HttpStatus } from '@/generated'
import { encodeAuthState, isValidCodeChallenge } from './lib'

export default async (req: GetAuthorizeUrlRequest): Promise<GetAuthorizeUrlResponse> => {
  const { back, codeChallenge } = req.params

  // OIDC may be unconfigured (no Cognito settings) — e.g. in a preview sandbox where the api
  // runs self-contained. Return a structured error instead of throwing, so the client gets a
  // JSON/text 503 it can explain ("auth service misconfigured") rather than an HTML 500 that
  // the login flow mistakes for a CloudFront SPA fallback.
  const oidc = config.oidc
  if (!oidc) {
    logger.warn('authorizeUrl requested but OIDC is not configured')
    return new HttpResponse(
      HttpStatus.SERVICE_UNAVAILABLE,
      'OIDC is not configured on this API — login is unavailable.'
    )
  }

  if (codeChallenge !== undefined && !isValidCodeChallenge(codeChallenge)) {
    return new HttpResponse(HttpStatus.BAD_REQUEST, 'codeChallenge must be a base64url S256 challenge')
  }

  // PKCE (RFC 7636): the browser keeps the verifier and sends only its SHA-256 challenge. The
  // provider binds the code to it, so the code can be redeemed only by that browser. The state
  // (the caller's return origin, plus the PKCE mark) is also returned so the browser can check
  // that the callback belongs to the login it started.
  const state = encodeAuthState(back, { pkce: Boolean(codeChallenge) })

  const url = oidc.client.authorizationUrl({
    scope: oidc.scopes,
    state,
    redirect_uri: oidc.loginCallbackUrl,
    ...(codeChallenge && { code_challenge: codeChallenge, code_challenge_method: 'S256' }),
  })

  logger.debug('authorizeUrl url:', { url, redirectUri: oidc.loginCallbackUrl, pkce: Boolean(codeChallenge) })

  return { authorizeUrl: url, state }
}
