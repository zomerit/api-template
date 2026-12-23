import { db } from '@/app'
import { config } from '@/config'
import { eq } from 'drizzle-orm'
import { OAuthError } from '../errors'
import { oauthClients, type OAuthClientRow } from '../schema'
import { isAllowedRedirectUri } from './redirect-uri'
import { guardedGetJson, SafeFetchError, type GuardedGetOptions } from './safe-fetch'

// RFC 0153 §10.3 — who a client is: a client ID metadata document (its `client_id` is an https URL),
// or a registration this server made (`mcpc_…`). Names and URIs are untrusted text, kept short.

export const DOCUMENT_MAX_BYTES = 5 * 1024
const DOCUMENT_TIMEOUT_MS = 3000
const MIN_CACHE_SECONDS = 5 * 60
const MAX_CACHE_SECONDS = 24 * 60 * 60
export const MAX_NAME_LENGTH = 100
export const MAX_REDIRECT_URIS = 10

export type ResolvedClient = {
  clientId: string
  source: 'document' | 'registered'
  name: string
  clientUri: string | null
  redirectUris: string[]
  applicationType: 'web' | 'native'
  /** The host serving the client's document, shown on the consent page. */
  documentHost: string | null
}

let fetchOptions: Partial<GuardedGetOptions> = {}

/** Test seam: a resolver for `guardedGetJson`, or loopback allowed. */
export function setClientFetchForTests(options: Partial<GuardedGetOptions>): void {
  fetchOptions = options
}

export function isDocumentClientId(clientId: string): boolean {
  if (!clientId.startsWith('https://') && !(config.mcp.allowLocalDocuments && clientId.startsWith('http://')))
    return false
  try {
    const url = new URL(clientId)
    // A path is required (the specification), and the id must be the URL exactly as written.
    return url.pathname.length > 1 && !url.hash && url.href === clientId
  } catch {
    return false
  }
}

function toResolved(row: OAuthClientRow): ResolvedClient {
  return {
    clientId: row.clientId,
    source: row.source,
    name: row.name,
    clientUri: row.clientUri,
    redirectUris: row.redirectUris,
    applicationType: row.applicationType,
    documentHost: row.source === 'document' ? new URL(row.clientId).host : null,
  }
}

/** `Cache-Control: max-age`, clamped to five minutes – a day. */
export function cacheSeconds(cacheControl: string | undefined): number {
  const match = /(?:^|,)\s*max-age=(\d{1,9})/i.exec(cacheControl ?? '')
  const seconds = match ? Number(match[1]) : MIN_CACHE_SECONDS
  return Math.min(MAX_CACHE_SECONDS, Math.max(MIN_CACHE_SECONDS, seconds))
}

export const clean = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ').slice(0, max) : null

/** Checks a fetched document against its URL (CIMD §4): `client_id` equal, a name, redirect URIs. */
export function parseClientDocument(url: string, json: unknown) {
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new OAuthError('invalid_client', 'The client metadata document is not a JSON object.')
  const doc = json as Record<string, unknown>
  if (doc.client_id !== url)
    throw new OAuthError('invalid_client', 'The client metadata document names a different client_id.')
  const name = clean(doc.client_name, MAX_NAME_LENGTH)
  if (!name) throw new OAuthError('invalid_client', 'The client metadata document has no client_name.')
  const applicationType = doc.application_type === 'native' ? 'native' : 'web'
  const uris = Array.isArray(doc.redirect_uris)
    ? doc.redirect_uris.filter((u): u is string => typeof u === 'string')
    : []
  const redirectUris = uris.slice(0, MAX_REDIRECT_URIS).filter((u) => isAllowedRedirectUri(u, applicationType))
  if (redirectUris.length === 0)
    throw new OAuthError('invalid_client', 'The client metadata document lists no usable redirect_uris.')
  // `token_endpoint_auth_method` is the client's *preference*; `..._methods_supported` is what it
  // can actually do. ChatGPT prefers private_key_jwt and also lists "none", and this server offers
  // only "none" (metadata.ts), so a conformant client authenticates with PKCE alone — exactly the
  // public-client posture. Refusing on the preference alone locks out a client that can comply.
  const method = doc.token_endpoint_auth_method
  const alsoSupported = Array.isArray(doc.token_endpoint_auth_methods_supported)
    ? doc.token_endpoint_auth_methods_supported
    : []
  if (method !== undefined && method !== 'none' && !alsoSupported.includes('none')) {
    throw new OAuthError('invalid_client', 'Only public clients (token_endpoint_auth_method "none") are supported.')
  }
  return { name, clientUri: clean(doc.client_uri, 300), redirectUris, applicationType } as const
}

async function fetchDocument(clientId: string, cached: OAuthClientRow | undefined): Promise<ResolvedClient> {
  let response
  try {
    response = await guardedGetJson(clientId, {
      maxBytes: DOCUMENT_MAX_BYTES,
      timeoutMs: DOCUMENT_TIMEOUT_MS,
      allowLoopback: config.mcp.allowLocalDocuments,
      ...fetchOptions,
    })
  } catch (error) {
    const reason = error instanceof SafeFetchError ? error.reason : 'could not be fetched'
    throw new OAuthError('invalid_client', `The client metadata document ${reason}.`)
  }
  if (response.status !== 200)
    throw new OAuthError('invalid_client', `The client metadata document answered ${response.status}.`)
  const parsed = parseClientDocument(clientId, response.json)
  const now = new Date()
  const values = {
    clientId,
    source: 'document' as const,
    name: parsed.name,
    clientUri: parsed.clientUri,
    redirectUris: parsed.redirectUris,
    applicationType: parsed.applicationType,
    documentFetchedAt: now,
    documentExpiresAt: new Date(now.getTime() + cacheSeconds(response.headers['cache-control']) * 1000),
  }
  const [row] = cached
    ? await db.update(oauthClients).set(values).where(eq(oauthClients.id, cached.id)).returning()
    : await db
        .insert(oauthClients)
        .values(values)
        .onConflictDoUpdate({ target: oauthClients.clientId, set: values })
        .returning()
  return toResolved(row)
}

/** The client a `client_id` names, its document fetched (or re-fetched once its copy expired). */
export async function resolveClient(clientId: unknown): Promise<ResolvedClient> {
  if (typeof clientId !== 'string' || !clientId || clientId.length > 500) {
    throw new OAuthError('invalid_client', 'client_id is missing or too long.')
  }
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1)
  if (isDocumentClientId(clientId)) {
    if (row?.source === 'document' && row.documentExpiresAt && row.documentExpiresAt > new Date())
      return toResolved(row)
    return fetchDocument(clientId, row)
  }
  if (row?.source === 'registered') return toResolved(row)
  throw new OAuthError('invalid_client', 'Unknown client_id. Register first, or use a client ID metadata document.')
}

export async function touchClient(clientId: string): Promise<void> {
  await db.update(oauthClients).set({ lastUsedAt: new Date() }).where(eq(oauthClients.clientId, clientId))
}
