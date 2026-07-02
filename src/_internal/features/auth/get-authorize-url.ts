import { logger } from '@/app'
import { config } from '@/config'
import { GetAuthorizeUrlRequest, GetAuthorizeUrlResponse } from '@/generated'
import assert from 'node:assert'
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
  // back to the app that started login (web, web-project, web-backoffice, …).
  const state = encodeAuthState(req.params.back)

  assert(config.oidc, 'OIDC is not initialized, configuration init is missing!')
  const url = config.oidc.client.authorizationUrl({
    scope: config.oidc.scopes,
    state: state,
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
