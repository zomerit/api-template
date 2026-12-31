import { db, logger } from '@/app'
import { config } from '@/config'
import { accounts } from '@/db'
import { getOrCreateAccount } from '@/features'
import { UserSession } from '@/generated'
import { resolveSessionRoles } from '@internal/features/access'
import { and, eq, sql } from 'drizzle-orm'
import { createSession } from './create-session'
import { decodeToken } from './decode-token'
import { namesFromClaim, type PersonName } from './person-name'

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

  const names = namesFromClaim(claim)
  const account = await withName(await getOrCreateAccount(email, names.firstName, names.lastName), names)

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

type Account = typeof accounts.$inferSelect

/**
 * Gives an account that has no name the one its person signed up with (RFC 0156): until then the api never
 * asked the provider for it. A name on the account, even half of one, is the person's own and stays. If it
 * can't be saved, that costs them the name and not the sign-in.
 */
async function withName(account: Account, { firstName, lastName }: PersonName): Promise<Account> {
  if (account.firstName || account.lastName || !(firstName || lastName)) return account
  try {
    const [named] = await db
      .update(accounts)
      .set({ firstName, lastName })
      // Checked again in the statement: they may be saving their profile right now.
      .where(and(eq(accounts.id, account.id), sql`concat(${accounts.firstName}, ${accounts.lastName}) = ''`))
      .returning()
    return named ?? account
  } catch (error) {
    // Only the code: Drizzle's message repeats the statement's values, and here those are the person's name.
    const err = error as { code?: string; cause?: { code?: string } } | null
    const code = err?.code ?? err?.cause?.code ?? 'no error code'
    logger.warn(`SIGNIN: could not save the name of account '${account.id}' (${code})`)
    return account
  }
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
