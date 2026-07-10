import { logger } from '@/app'
import { config } from '@/config'
import { GetAuthorizeUrlRequest, GetAuthorizeUrlResponse, HttpResponse, HttpStatus } from '@/generated'
import { encodeAuthState } from './lib'

export default async (req: GetAuthorizeUrlRequest): Promise<GetAuthorizeUrlResponse> => {
  /**
   * PKCE: The following MUST be generated for every redirect to the
   * authorization_endpoint. You must store the code_verifier and state in the
   * end-user session such that it can be recovered as the user gets redirected
   * from the authorization server back to your application.
   */
  // const codeVerifier = generators.codeVerifier()
  //const code_challenge = generators.codeChallenge(codeVerifier)
  // const nonce = generators.nonce()

  // Pack the caller's return origin into `state` so the callback can route the user
  // back to the app that started login (default web app or any).
  const state = encodeAuthState(req.params.back)

  // OIDC may be unconfigured (no Cognito settings) — e.g. in a preview sandbox where the api
  // runs self-contained. Return a structured error instead of throwing, so the client gets a
  // JSON/text 503 it can explain ("auth service misconfigured") rather than an HTML 500 that
  // the login flow mistakes for a CloudFront SPA fallback.
  if (!config.oidc) {
    logger.warn('authorizeUrl requested but OIDC is not configured')
    return new HttpResponse(
      HttpStatus.SERVICE_UNAVAILABLE,
      'OIDC is not configured on this API — login is unavailable.'
    )
  }

  const url = config.oidc.client.authorizationUrl({
    scope: config.oidc.scopes,
    state,
    redirect_uri: config.oidc.loginCallbackUrl,
    // nonce,
    // code_challenge,
    // code_challenge_method: "S256",
  })

  logger.debug('authorizeUrl url:', { url, redirectUri: config.oidc.loginCallbackUrl })

  // ev.verifier = codeVerifier
  // ev.nonce = nonce

  return { authorizeUrl: url }
}
