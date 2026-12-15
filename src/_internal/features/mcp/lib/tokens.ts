import { db } from '@/app'
import { config } from '@/config'
import type { UserSession } from '@/generated'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { OAuthError } from '../errors'
import { oauthGrants, oauthTokens, type McpPrincipalClaims, type OAuthGrantRow } from '../schema'
import { hashSecret, newSecret } from './secrets'

// RFC 0153 §10.5 — opaque, hashed, resource-bound tokens. Access: 1 hour. Refresh: 90 days from its
// last use, rotating; one presented twice ends its connection. Personal: 90 days by default, a year at most.

export const ACCESS_TTL_SECONDS = 60 * 60
export const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60
export const PERSONAL_DEFAULT_DAYS = 90
export const PERSONAL_MAX_DAYS = 365

export type TokenResponse = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000)

export function principalOf(session: UserSession): McpPrincipalClaims {
  return {
    email: session.email ?? '',
    firstName: session.firstName ?? '',
    lastName: session.lastName ?? '',
    sub: session.sub ?? '',
  }
}

/** An access token and a refresh token for a grant, the refresh token in `familyId`'s chain. */
export async function issueTokens(
  grant: OAuthGrantRow,
  scopes: string[],
  prefix: string,
  familyId: string = randomUUID()
): Promise<TokenResponse> {
  const access = newSecret(prefix, 'at')
  const refresh = newSecret(prefix, 'rt')
  const common = { grantId: grant.id, accountId: grant.accountId, scopes, resource: config.mcp.url }
  await db.insert(oauthTokens).values([
    { ...common, tokenHash: hashSecret(access), kind: 'access', expiresAt: inSeconds(ACCESS_TTL_SECONDS) },
    { ...common, tokenHash: hashSecret(refresh), kind: 'refresh', familyId, expiresAt: inSeconds(REFRESH_TTL_SECONDS) },
  ])
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
    scope: scopes.join(' '),
  }
}

/** Ends a connection: the grant and every token it holds. */
export async function revokeGrant(grantId: string): Promise<void> {
  const now = new Date()
  await db.transaction(async (tx) => {
    await tx
      .update(oauthGrants)
      .set({ revokedAt: now })
      .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)))
    await tx
      .update(oauthTokens)
      .set({ revokedAt: now })
      .where(and(eq(oauthTokens.grantId, grantId), isNull(oauthTokens.revokedAt)))
  })
}

/**
 * `grant_type=refresh_token`: a live refresh token of this client buys a new pair in the same chain.
 * A token already used is a stolen one or a replay: the whole connection ends (RFC 9700 §4.14.2).
 */
export async function rotateRefresh(presented: unknown, clientId: string, prefix: string): Promise<TokenResponse> {
  if (typeof presented !== 'string' || !presented) throw new OAuthError('invalid_request', 'refresh_token is required.')
  const [row] = await db
    .select({ token: oauthTokens, grant: oauthGrants })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(and(eq(oauthTokens.tokenHash, hashSecret(presented)), eq(oauthTokens.kind, 'refresh')))
    .limit(1)
  if (!row) throw new OAuthError('invalid_grant', 'Unknown refresh token.')
  if (row.grant.clientId !== clientId)
    throw new OAuthError('invalid_grant', 'The refresh token belongs to another client.')
  if (row.token.usedAt) {
    await revokeGrant(row.grant.id)
    throw new OAuthError('invalid_grant', 'The refresh token was already used; the connection has been ended.')
  }
  if (row.token.revokedAt || row.grant.revokedAt || row.token.expiresAt <= new Date()) {
    throw new OAuthError('invalid_grant', 'The refresh token has expired or was revoked.')
  }
  // Mark used only if nobody beat us to it, so two racing refreshes can't both succeed.
  const claimed = await db
    .update(oauthTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(oauthTokens.id, row.token.id), isNull(oauthTokens.usedAt)))
    .returning({ id: oauthTokens.id })
  if (claimed.length === 0) {
    await revokeGrant(row.grant.id)
    throw new OAuthError('invalid_grant', 'The refresh token was already used; the connection has been ended.')
  }
  // The scopes can only have shrunk since (the person allowed fewer on a later consent).
  const scopes = row.token.scopes.filter((s) => row.grant.scopes.includes(s))
  return issueTokens(row.grant, scopes, prefix, row.token.familyId ?? randomUUID())
}

/** RFC 7009: a refresh token ends its connection; an access or personal token ends itself. Unknown is fine. */
export async function revokePresented(presented: unknown): Promise<void> {
  if (typeof presented !== 'string' || !presented) return
  const [token] = await db
    .select()
    .from(oauthTokens)
    .where(eq(oauthTokens.tokenHash, hashSecret(presented)))
    .limit(1)
  if (!token) return
  if (token.kind === 'refresh' && token.grantId) return revokeGrant(token.grantId)
  await db.update(oauthTokens).set({ revokedAt: new Date() }).where(eq(oauthTokens.id, token.id))
}

export async function createPersonalToken(
  session: UserSession,
  input: { name: string; scopes: string[]; expiresInDays: number },
  prefix: string
): Promise<{ token: string; id: string; expiresAt: Date }> {
  const token = newSecret(prefix, 'pat')
  const expiresAt = inSeconds(input.expiresInDays * 24 * 60 * 60)
  const [row] = await db
    .insert(oauthTokens)
    .values({
      tokenHash: hashSecret(token),
      kind: 'personal',
      accountId: session.acc,
      name: input.name,
      principal: principalOf(session),
      scopes: input.scopes,
      resource: config.mcp.url,
      expiresAt,
    })
    .returning({ id: oauthTokens.id })
  return { token, id: row.id, expiresAt }
}

/**
 * Ends every connection and personal token of an account. The app calls it when it deletes an
 * account (RFC 0153 §10.6), as it calls `removePushDevices`. Returns how many it ended.
 */
export async function disconnectAll(accountId: string): Promise<number> {
  const grants = await db
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.accountId, accountId), isNull(oauthGrants.revokedAt)))
  for (const grant of grants) await revokeGrant(grant.id)
  const personal = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.accountId, accountId), eq(oauthTokens.kind, 'personal'), isNull(oauthTokens.revokedAt)))
    .returning({ id: oauthTokens.id })
  return grants.length + personal.length
}

/** Ends one of the account's connections (a grant) or personal tokens; false when it has none by that id. */
export async function endConnection(accountId: string, id: string): Promise<boolean> {
  const [grant] = await db
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.id, id), eq(oauthGrants.accountId, accountId), isNull(oauthGrants.revokedAt)))
    .limit(1)
  if (grant) {
    await revokeGrant(grant.id)
    return true
  }
  const ended = await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(oauthTokens.id, id),
        eq(oauthTokens.accountId, accountId),
        inArray(oauthTokens.kind, ['personal']),
        isNull(oauthTokens.revokedAt)
      )
    )
    .returning({ id: oauthTokens.id })
  return ended.length > 0
}
