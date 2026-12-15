import { db } from '@/app'
import type { UserSession } from '@/generated'
import { and, eq, isNull } from 'drizzle-orm'
import type { McpDefinition } from '../declare'
import { OAuthError } from '../errors'
import { oauthClients, oauthCodes, oauthGrants, oauthRequests, type OAuthRequestRow } from '../schema'
import { describeRedirect } from './redirect-uri'
import { withParams } from './responses'
import { hashSecret, newSecret } from './secrets'
import { principalOf } from './tokens'

// RFC 0153 §8.1 and §10.1 — the consent page's three calls: what to show, Allow, Cancel. Each answer to
// the browser is a URL on the client's redirect URI, carrying `state` and `iss`.

const CODE_TTL_MS = 5 * 60_000

export class ConsentError extends Error {
  constructor(
    readonly status: 404 | 409,
    message: string
  ) {
    super(message)
  }
}

async function liveRequest(id: string): Promise<OAuthRequestRow> {
  const [row] = await db.select().from(oauthRequests).where(eq(oauthRequests.id, id)).limit(1)
  if (!row) throw new ConsentError(404, 'This request to connect an app does not exist.')
  if (row.decidedAt) throw new ConsentError(409, 'This request was already answered.')
  if (row.expiresAt <= new Date()) throw new ConsentError(409, 'This request has expired. Start again from the app.')
  return row
}

export async function describeRequest(id: string, definition: McpDefinition) {
  const [row] = await db
    .select({ request: oauthRequests, client: oauthClients })
    .from(oauthRequests)
    .leftJoin(oauthClients, eq(oauthClients.clientId, oauthRequests.clientId))
    .where(eq(oauthRequests.id, id))
    .limit(1)
  if (!row) throw new ConsentError(404, 'This request to connect an app does not exist.')
  const { request, client } = row
  return {
    id: request.id,
    appTitle: definition.title,
    consentNote: definition.consentNote ?? null,
    client: {
      name: client?.name ?? 'An unknown app',
      source: client?.source ?? 'registered',
      documentHost: client?.source === 'document' ? new URL(client.clientId).host : null,
    },
    redirect: describeRedirect(request.redirectUri),
    scopes: definition.scopes
      .filter((s) => request.scopes.includes(s.name))
      .map(({ name, label }) => ({ name, label })),
    expiresAt: request.expiresAt.toISOString(),
    decided: Boolean(request.decidedAt),
    expired: request.expiresAt <= new Date(),
  }
}

/** Marks the request answered, once: a second Allow (or a race) finds nothing to claim. */
async function claim(id: string): Promise<void> {
  const claimed = await db
    .update(oauthRequests)
    .set({ decidedAt: new Date() })
    .where(and(eq(oauthRequests.id, id), isNull(oauthRequests.decidedAt)))
    .returning({ id: oauthRequests.id })
  if (claimed.length === 0) throw new ConsentError(409, 'This request was already answered.')
}

/**
 * Allow: the person's chosen scopes (a non-empty subset of those asked), one live connection per
 * person and client (an existing one takes the new scopes), a five-minute single-use code.
 */
export async function approveRequest(
  id: string,
  scopes: string[],
  session: UserSession,
  prefix: string
): Promise<string> {
  const request = await liveRequest(id)
  const chosen = [...new Set(scopes)].filter((s) => request.scopes.includes(s))
  if (chosen.length === 0) throw new OAuthError('invalid_scope', 'Choose at least one of the scopes the app asked for.')
  await claim(id)

  const code = newSecret(prefix, 'code')
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.accountId, session.acc),
          eq(oauthGrants.clientId, request.clientId),
          isNull(oauthGrants.revokedAt)
        )
      )
      .limit(1)
    const grantId = existing
      ? (
          await tx
            .update(oauthGrants)
            .set({ scopes: chosen, principal: principalOf(session) })
            .where(eq(oauthGrants.id, existing.id))
            .returning({ id: oauthGrants.id })
        )[0].id
      : (
          await tx
            .insert(oauthGrants)
            .values({
              accountId: session.acc,
              clientId: request.clientId,
              scopes: chosen,
              principal: principalOf(session),
            })
            .returning({ id: oauthGrants.id })
        )[0].id
    await tx.insert(oauthCodes).values({
      codeHash: hashSecret(code),
      requestId: request.id,
      grantId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
      scopes: chosen,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    })
  })
  return withParams(request.redirectUri, { code, state: request.state })
}

export async function denyRequest(id: string): Promise<string> {
  const request = await liveRequest(id)
  await claim(id)
  return withParams(request.redirectUri, {
    error: 'access_denied',
    error_description: 'The person did not allow the connection.',
    state: request.state,
  })
}
