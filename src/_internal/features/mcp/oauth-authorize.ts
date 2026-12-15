import { db } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, OauthAuthorizeRequest, OauthAuthorizeResponse } from '@/generated'
import { joinURL } from 'ufo'
import { settingsOf } from './declare'
import { OAuthError } from './errors'
import { requireMcp } from './load-mcp'
import { resolveClient } from './lib/clients'
import { redirectUriMatches } from './lib/redirect-uri'
import { redirectTo, withParams } from './lib/responses'
import { parseRequestedScopes } from './lib/scopes'
import { isS256Challenge } from './lib/secrets'
import { oauthRequests } from './schema'

const REQUEST_TTL_MS = 10 * 60_000

/** An error the client's developer reads, never redirected anywhere (RFC 6749 §4.1.2.1). */
function notRedirected(description: string): HttpResponse {
  return new HttpResponse(HttpStatus.BAD_REQUEST, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    body: `This request to connect an app can't be used: ${description}`,
  })
}

/**
 * RFC 0153 §10.4 — checks an authorization request, keeps it for ten minutes and sends the browser to
 * the app's consent page. A bad client or redirect URI is answered here; anything else goes back to the
 * client with `error`, `state` and `iss`.
 */
export default async (req: OauthAuthorizeRequest): Promise<OauthAuthorizeResponse> => {
  const p = req.params
  let definition
  try {
    definition = await requireMcp('the authorization endpoint')
  } catch (error) {
    return notRedirected(error instanceof OAuthError ? error.description : 'AI connectors are off for this app.')
  }

  let client
  try {
    client = await resolveClient(p.client_id)
  } catch (error) {
    return notRedirected(error instanceof OAuthError ? error.description : 'the client could not be identified.')
  }
  if (!p.redirect_uri || !redirectUriMatches(client.redirectUris, p.redirect_uri)) {
    return notRedirected('redirect_uri is not one the client lists.')
  }

  const back = (error: string, description: string) =>
    redirectTo(withParams(p.redirect_uri!, { error, error_description: description, state: p.state }))
  if (p.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.')
  if (p.code_challenge_method !== 'S256' || !isS256Challenge(p.code_challenge)) {
    return back('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
  }
  // RFC 8707: this server has one resource. A missing one means it (older clients don't send it).
  if (p.resource && p.resource.replace(/\/$/, '') !== config.mcp.url.replace(/\/$/, '')) {
    return back('invalid_target', `This server's resource is ${config.mcp.url}.`)
  }

  const [request] = await db
    .insert(oauthRequests)
    .values({
      clientId: client.clientId,
      redirectUri: p.redirect_uri,
      codeChallenge: p.code_challenge,
      scopes: parseRequestedScopes(p.scope, definition.scopes),
      resource: config.mcp.url,
      state: p.state ?? null,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    })
    .returning({ id: oauthRequests.id })

  return redirectTo(joinURL(config.homePageUrl, settingsOf(definition).consentPath, request.id))
}
