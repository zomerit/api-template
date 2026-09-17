import { logger } from '@/app'
import { config } from '@/config'
import { getOrCreateAccount } from '@/features'
import { UserSession } from '@/generated'
import { createSession } from './create-session'
import { decodeToken } from './decode-token'

/**
 * Redeems an OIDC authorization code for a signed-in session: the token grant, the id token's
 * checks, and the app's account row. `codeVerifier` is the PKCE verifier when the login began
 * with a `code_challenge` — the provider refuses the grant without it.
 *
 * Not re-exported from `./index`: it imports the app's `@/features` barrel, which itself
 * re-exports this lib.
 */
export async function signInWithAuthorizationCode(code: string, codeVerifier?: string): Promise<UserSession> {
  const oidc = config.oidc
  if (!oidc) throw new Error('OIDC is not configured on this API — login is unavailable.')

  //TODO: use access_token, refresh_token
  const { id_token } = await oidc.client.grant({
    grant_type: 'authorization_code',
    client_id: oidc.clientId,
    redirect_uri: oidc.loginCallbackUrl,
    code,
    ...(codeVerifier && { code_verifier: codeVerifier }),
  })
  if (!id_token) throw new Error('The identity provider returned no id token.')

  const { email, first_name, last_name, sub } = await decodeToken(oidc.issuer, oidc.authTimeTolerance, id_token)

  const account = await getOrCreateAccount(email, first_name, last_name)

  logger.info(`SIGNIN: User '${email}' signed in.`)
  return createSession({
    acc: account.id,
    sub,
    email,
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    roles: [],
  })
}

/** Logs why a code exchange failed. The OIDC client surfaces transport failures axios-shaped. */
export function logSignInFailure(context: string, error: unknown): string {
  const err = error as {
    message?: string
    request?: unknown
    response?: { status?: number; statusText?: string; data?: unknown }
  }
  logger.error(`${context}: ${err?.message}`)
  if (err?.response) {
    logger.error(`Token exchange failed with status ${err.response.status}: ${err.response.statusText}`)
    logger.error(`Error response data: ${JSON.stringify(err.response.data)}`)
  } else if (err?.request) {
    logger.error(`Token exchange request failed: ${err.message}`)
  } else {
    logger.error(`${context} error`, { error })
  }
  return err?.message || 'Sign-in failed'
}
