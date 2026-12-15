import { db } from '@/app'
import { config } from '@/config'
import type { UserSession } from '@/generated'
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { McpConnection, McpDefinition } from '../declare'
import { oauthClients, oauthGrants, oauthTokens, type McpPrincipalClaims } from '../schema'
import { hashSecret } from './secrets'

// RFC 0153 §9.2 — who a request to `/mcp` acts as, read from its token and nothing else.

export type McpCaller = {
  accountId: string
  session: UserSession
  scopes: string[]
  connection: McpConnection
  context: Record<string, unknown>
}

/** "Last used" is written at most once a minute, so a busy client doesn't write on every call. */
const TOUCH_AFTER_MS = 60_000

/** True when RFC 0124's Suspend holds for the account. An app without the access tables has none. */
export async function isSuspended(accountId: string): Promise<boolean> {
  try {
    const result = await db.execute(
      sql`select 1 from access_people where account_id = ${accountId} and suspended_at is not null limit 1`
    )
    return (result.rows?.length ?? 0) > 0
  } catch (error) {
    if (
      (error as { code?: string }).code === '42P01' ||
      (error as { cause?: { code?: string } }).cause?.code === '42P01'
    )
      return false
    throw error
  }
}

function sessionFor(accountId: string, claims: McpPrincipalClaims, expiresAt: Date, sid: string): UserSession {
  return {
    acc: accountId,
    email: claims.email,
    firstName: claims.firstName,
    lastName: claims.lastName,
    sub: claims.sub,
    // Never `staff` (RFC D11): a person's AI works with their own access only.
    roles: [],
    sid,
    createdAt: Date.now(),
    expiresAt: expiresAt.getTime(),
  }
}

/**
 * The caller a bearer token names, or null when it is unknown, expired, revoked, for another
 * resource, its connection ended, its person suspended, or `principal()` refuses them.
 */
export async function findCaller(presented: string, definition: McpDefinition): Promise<McpCaller | null> {
  if (!presented || presented.length > 200) return null
  const now = new Date()
  const [row] = await db
    .select({ token: oauthTokens, grant: oauthGrants, clientName: oauthClients.name })
    .from(oauthTokens)
    .leftJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .leftJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .where(
      and(
        eq(oauthTokens.tokenHash, hashSecret(presented)),
        inArray(oauthTokens.kind, ['access', 'personal']),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.expiresAt, now),
        // RFC 8707: a token is for this server's MCP address, and nowhere else.
        eq(oauthTokens.resource, config.mcp.url)
      )
    )
    .limit(1)
  if (!row) return null
  const { token, grant } = row
  if (token.kind === 'access' && (!grant || grant.revokedAt)) return null
  const claims = token.kind === 'personal' ? token.principal : grant?.principal
  if (!claims) return null
  if (await isSuspended(token.accountId)) return null

  let context: Record<string, unknown> = {}
  if (definition.principal) {
    const found = await definition.principal(token.accountId)
    if (!found) return null
    context = found.context ?? {}
  }

  const stale = new Date(now.getTime() - TOUCH_AFTER_MS)
  await db
    .update(oauthTokens)
    .set({ lastUsedAt: now })
    .where(and(eq(oauthTokens.id, token.id), or(isNull(oauthTokens.lastUsedAt), lt(oauthTokens.lastUsedAt, stale))))
  if (grant) {
    await db
      .update(oauthGrants)
      .set({ lastUsedAt: now })
      .where(and(eq(oauthGrants.id, grant.id), or(isNull(oauthGrants.lastUsedAt), lt(oauthGrants.lastUsedAt, stale))))
  }

  const connection: McpConnection = grant
    ? { id: grant.id, kind: 'oauth', clientName: row.clientName ?? 'An AI app' }
    : { id: token.id, kind: 'personal', clientName: token.name ?? 'Personal token' }
  return {
    accountId: token.accountId,
    session: sessionFor(token.accountId, claims, token.expiresAt, `mcp:${connection.id}`),
    // Personal tokens keep the scopes they were made with; an access token can only have shrunk with its grant.
    scopes: grant ? token.scopes.filter((s) => grant.scopes.includes(s)) : token.scopes,
    connection,
    context,
  }
}
