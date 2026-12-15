import { db } from '@/app'
import { OauthRegisterRequest, OauthRegisterResponse } from '@/generated'
import { OAuthError } from './errors'
import { requireMcp } from './load-mcp'
import { clean, MAX_NAME_LENGTH, MAX_REDIRECT_URIS } from './lib/clients'
import { addressKey, hit } from './lib/rate-counts'
import { isAllowedRedirectUri } from './lib/redirect-uri'
import { clientAddress, oauthFailure, oauthJson } from './lib/responses'
import { newRegisteredClientId } from './lib/secrets'
import { oauthClients } from './schema'

const REGISTRATIONS_PER_HOUR = 20

/**
 * RFC 7591 dynamic registration — deprecated by MCP 2026-07-28 in favour of client ID metadata
 * documents, and kept for the clients that still use it (RFC 0153 D6). Public clients only.
 */
export default async (req: OauthRegisterRequest): Promise<OauthRegisterResponse> => {
  try {
    await requireMcp('client registration')
    if (await hit(`ip:${addressKey(clientAddress(req.headers))}:register`, 3600, REGISTRATIONS_PER_HOUR)) {
      throw new OAuthError('slow_down', 'Too many registrations from this address. Try again later.', 429)
    }
    const meta = (req.body ?? {}) as Record<string, unknown>
    const method = meta.token_endpoint_auth_method ?? 'none'
    if (method !== 'none') {
      throw new OAuthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported.')
    }
    const grantTypes = Array.isArray(meta.grant_types) ? meta.grant_types : ['authorization_code']
    if (!grantTypes.includes('authorization_code')) {
      throw new OAuthError('invalid_client_metadata', 'grant_types must include authorization_code.')
    }
    const applicationType = meta.application_type === 'native' ? 'native' : 'web'
    const uris = Array.isArray(meta.redirect_uris) ? meta.redirect_uris : []
    if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
      throw new OAuthError('invalid_redirect_uri', `Give 1–${MAX_REDIRECT_URIS} redirect_uris.`)
    }
    for (const uri of uris) {
      if (typeof uri !== 'string' || !isAllowedRedirectUri(uri, applicationType)) {
        throw new OAuthError(
          'invalid_redirect_uri',
          `${String(uri).slice(0, 100)} is not allowed: use https, a loopback http address, or (native apps) an app scheme.`
        )
      }
    }
    const name = clean(meta.client_name, MAX_NAME_LENGTH) ?? 'An AI app'
    const clientUri = clean(meta.client_uri, 300)
    const [row] = await db
      .insert(oauthClients)
      .values({
        clientId: newRegisteredClientId(),
        source: 'registered',
        name,
        clientUri,
        redirectUris: uris as string[],
        applicationType,
      })
      .returning()
    return oauthJson(201, {
      client_id: row.clientId,
      client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
      client_name: row.name,
      ...(row.clientUri ? { client_uri: row.clientUri } : {}),
      redirect_uris: row.redirectUris,
      application_type: row.applicationType,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
  } catch (error) {
    return oauthFailure(error)
  }
}
