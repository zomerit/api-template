import { db } from '@/app'
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import { oauthClients, oauthGrants, oauthTokens } from '../schema'

export type ConnectionDto = {
  id: string
  kind: 'oauth' | 'personal'
  name: string
  clientHost: string | null
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** RFC 0153 §8.2 — the account's live connections and personal tokens, newest first. */
export async function listConnections(accountId: string): Promise<ConnectionDto[]> {
  const grants = await db
    .select({ grant: oauthGrants, client: oauthClients })
    .from(oauthGrants)
    .leftJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .where(and(eq(oauthGrants.accountId, accountId), isNull(oauthGrants.revokedAt)))
    .orderBy(desc(oauthGrants.createdAt))
  const personal = await db
    .select()
    .from(oauthTokens)
    .where(
      and(
        eq(oauthTokens.accountId, accountId),
        eq(oauthTokens.kind, 'personal'),
        isNull(oauthTokens.revokedAt),
        gt(oauthTokens.expiresAt, new Date())
      )
    )
    .orderBy(desc(oauthTokens.createdAt))
  return [
    ...grants.map(({ grant, client }) => ({
      id: grant.id,
      kind: 'oauth' as const,
      name: client?.name ?? 'An AI app',
      clientHost: client?.source === 'document' ? new URL(client.clientId).host : null,
      scopes: grant.scopes,
      createdAt: grant.createdAt.toISOString(),
      lastUsedAt: iso(grant.lastUsedAt),
      expiresAt: null,
    })),
    ...personal.map((token) => ({
      id: token.id,
      kind: 'personal' as const,
      name: token.name ?? 'Personal token',
      clientHost: null,
      scopes: token.scopes,
      createdAt: token.createdAt.toISOString(),
      lastUsedAt: iso(token.lastUsedAt),
      expiresAt: iso(token.expiresAt),
    })),
  ]
}

/** RFC 0153 §14 — what the Studio shows: people with a live connection, how many, how many used this week. */
export async function connectionCounts(): Promise<{ people: number; live: number; usedLast7Days: number }> {
  const result = await db.execute(sql`
    with live as (
      select account_id, last_used_at from oauth_grants where revoked_at is null
      union all
      select account_id, last_used_at from oauth_tokens
        where kind = 'personal' and revoked_at is null and expires_at > now()
    )
    select count(distinct account_id)::int as people, count(*)::int as live,
           count(*) filter (where last_used_at > now() - interval '7 days')::int as used
    from live`)
  const row = (result.rows?.[0] ?? {}) as { people?: number; live?: number; used?: number }
  return { people: row.people ?? 0, live: row.live ?? 0, usedLast7Days: row.used ?? 0 }
}
