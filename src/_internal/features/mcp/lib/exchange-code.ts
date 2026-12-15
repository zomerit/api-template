import { db } from '@/app'
import { config } from '@/config'
import { and, eq, isNull } from 'drizzle-orm'
import { OAuthError } from '../errors'
import { oauthCodes, oauthGrants } from '../schema'
import { redirectUriMatches } from './redirect-uri'
import { hashSecret, verifyS256 } from './secrets'
import { issueTokens, revokeGrant, type TokenResponse } from './tokens'

/**
 * `grant_type=authorization_code` (RFC 6749 §4.1.3 with PKCE): the code, the same client and redirect
 * URI, a verifier matching the challenge, this server's resource. A code used twice is a replay: the
 * connection it made ends (RFC 6749 §4.1.2).
 */
export async function exchangeCode(
  input: { code?: string; clientId?: string; redirectUri?: string; verifier?: string; resource?: string },
  prefix: string
): Promise<TokenResponse> {
  if (!input.code || !input.clientId || !input.redirectUri || !input.verifier) {
    throw new OAuthError('invalid_request', 'code, client_id, redirect_uri and code_verifier are required.')
  }
  const [row] = await db
    .select({ code: oauthCodes, grant: oauthGrants })
    .from(oauthCodes)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthCodes.grantId))
    .where(eq(oauthCodes.codeHash, hashSecret(input.code)))
    .limit(1)
  if (!row) throw new OAuthError('invalid_grant', 'Unknown authorization code.')
  const { code, grant } = row
  if (code.usedAt) {
    await revokeGrant(grant.id)
    throw new OAuthError('invalid_grant', 'The authorization code was already used; the connection has been ended.')
  }
  if (code.expiresAt <= new Date() || grant.revokedAt) throw new OAuthError('invalid_grant', 'The authorization code has expired.')
  if (grant.clientId !== input.clientId) throw new OAuthError('invalid_grant', 'The code was issued to another client.')
  if (!redirectUriMatches([code.redirectUri], input.redirectUri) || input.redirectUri.length === 0) {
    throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request.')
  }
  if (!verifyS256(input.verifier, code.codeChallenge)) throw new OAuthError('invalid_grant', 'code_verifier does not match.')
  if (input.resource && input.resource.replace(/\/$/, '') !== config.mcp.url.replace(/\/$/, '')) {
    throw new OAuthError('invalid_target', `This server's resource is ${config.mcp.url}.`)
  }
  const claimed = await db
    .update(oauthCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(oauthCodes.codeHash, code.codeHash), isNull(oauthCodes.usedAt)))
    .returning({ hash: oauthCodes.codeHash })
  if (claimed.length === 0) {
    await revokeGrant(grant.id)
    throw new OAuthError('invalid_grant', 'The authorization code was already used; the connection has been ended.')
  }
  return issueTokens(grant, code.scopes, prefix)
}
