import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

// RFC 0153 §12 — AI connectors' own tables, created by `_internal/db/mcp/` only while the service is
// on. They reference no app table: an account is an id plus the claims a session needs, copied at
// consent. Every table is `system`: a connection names its server's address and is never copied.

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

/** What a session needs about the person, copied from the session that allowed the connection. */
export type McpPrincipalClaims = { email: string; firstName: string; lastName: string; sub: string }

export const oauthClients = pgTable('oauth_clients', {
  id: uuid()
    .default(sql`gen_uuid_v7()`)
    .primaryKey()
    .notNull(),
  /** A metadata document's https URL, or `mcpc_…` this server issued at registration. */
  clientId: text('client_id').notNull().unique(),
  source: text().$type<'document' | 'registered'>().notNull(),
  name: text().notNull(),
  clientUri: text('client_uri'),
  redirectUris: text('redirect_uris').array().notNull(),
  applicationType: text('application_type').$type<'web' | 'native'>().default('web').notNull(),
  documentFetchedAt: ts('document_fetched_at'),
  documentExpiresAt: ts('document_expires_at'),
  createdAt: ts('created_at').defaultNow().notNull(),
  lastUsedAt: ts('last_used_at'),
})

export const oauthRequests = pgTable('oauth_requests', {
  id: uuid()
    .default(sql`gen_uuid_v7()`)
    .primaryKey()
    .notNull(),
  clientId: text('client_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scopes: text().array().notNull(),
  resource: text().notNull(),
  state: text(),
  createdAt: ts('created_at').defaultNow().notNull(),
  expiresAt: ts('expires_at').notNull(),
  decidedAt: ts('decided_at'),
})

export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    accountId: uuid('account_id').notNull(),
    clientId: text('client_id').notNull(),
    scopes: text().array().notNull(),
    principal: jsonb().$type<McpPrincipalClaims>().notNull(),
    createdAt: ts('created_at').defaultNow().notNull(),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
  },
  (table) => [
    uniqueIndex('oauth_grants_live')
      .on(table.accountId, table.clientId)
      .where(sql`revoked_at IS NULL`),
  ]
)

export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey().notNull(),
  requestId: uuid('request_id').notNull(),
  grantId: uuid('grant_id')
    .notNull()
    .references(() => oauthGrants.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  resource: text().notNull(),
  scopes: text().array().notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
})

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    kind: text().$type<'access' | 'refresh' | 'personal'>().notNull(),
    grantId: uuid('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id').notNull(),
    /** Personal tokens: the name the person gave it, and the claims copied when it was made. */
    name: text(),
    principal: jsonb().$type<McpPrincipalClaims>(),
    scopes: text().array().notNull(),
    resource: text().notNull(),
    /** Refresh tokens: the rotation chain this one belongs to. */
    familyId: uuid('family_id'),
    createdAt: ts('created_at').defaultNow().notNull(),
    expiresAt: ts('expires_at').notNull(),
    lastUsedAt: ts('last_used_at'),
    usedAt: ts('used_at'),
    revokedAt: ts('revoked_at'),
  },
  (table) => [
    index('oauth_tokens_account_idx').on(table.accountId, table.kind),
    index('oauth_tokens_grant_idx').on(table.grantId),
  ]
)

export const mcpRateCounts = pgTable(
  'mcp_rate_counts',
  {
    key: text().notNull(),
    windowStart: ts('window_start').notNull(),
    count: integer().default(0).notNull(),
  },
  (table) => [primaryKey({ columns: [table.key, table.windowStart] })]
)

export type OAuthClientRow = typeof oauthClients.$inferSelect
export type OAuthRequestRow = typeof oauthRequests.$inferSelect
export type OAuthGrantRow = typeof oauthGrants.$inferSelect
export type OAuthTokenRow = typeof oauthTokens.$inferSelect
