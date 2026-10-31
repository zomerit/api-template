import { logger } from '@/app'
import { config } from '@/config'
import { getOrCreateAccount } from '@/features'
import { UserSession } from '@/generated'
import { resolveSessionRoles } from '@internal/features/access'
import { createSession } from './create-session'
import { decodeToken } from './decode-token'

/**
 * Redeems an OIDC authorization code for a signed-in session: the token grant, the id token's
 * checks, and the app's account row. `codeVerifier` is the PKCE verifier when the login began
 * with a `code_challenge` — the provider refuses the grant without it. The provider's refresh
 * token comes back too, for the refresh cookie (RFC 0103); the access token isn't used.
 *
 * Not re-exported from `./index`: it imports the app's `@/features` barrel, which itself
 * re-exports this lib.
 */
export async function signInWithAuthorizationCode(
  code: string,
  codeVerifier?: string
): Promise<{ session: UserSession; refreshToken?: string }> {
  const oidc = config.oidc
  if (!oidc) throw new Error('OIDC is not configured on this API — login is unavailable.')

  const { id_token, refresh_token } = await oidc.client.grant({
    grant_type: 'authorization_code',
    client_id: oidc.clientId,
    redirect_uri: oidc.loginCallbackUrl,
    code,
    ...(codeVerifier && { code_verifier: codeVerifier }),
  })
  if (!id_token) throw new Error('The identity provider returned no id token.')

  const session = await sessionFromIdToken(id_token)
  logger.info(`SIGNIN: User '${session.email}' signed in.`)
  return { session, refreshToken: refresh_token }
}

/** Verifies a provider id token and resolves its account into a new session — shared by sign-in and refresh. */
export async function sessionFromIdToken(idToken: string): Promise<UserSession> {
  const oidc = config.oidc
  if (!oidc) throw new Error('OIDC is not configured on this API — login is unavailable.')

  const claim = await decodeToken(oidc, idToken)
  const { email, sub } = claim

  const account = await getOrCreateAccount(
    email,
    claim.first_name ?? claim.given_name,
    claim.last_name ?? claim.family_name
  )

  return createSession({
    acc: account.id,
    sub,
    email,
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    // The account's roles from the access plugin (RFC 0112); [] where the app has none.
    roles: await resolveSessionRoles(account.id, email),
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
