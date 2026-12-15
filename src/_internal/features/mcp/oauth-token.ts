import { OauthTokenRequest, OauthTokenResponse } from '@/generated'
import { settingsOf } from './declare'
import { OAuthError } from './errors'
import { requireMcp } from './load-mcp'
import { touchClient } from './lib/clients'
import { exchangeCode } from './lib/exchange-code'
import { maybePrune } from './lib/prune'
import { addressKey, hit } from './lib/rate-counts'
import { clientAddress, field, oauthFailure, oauthJson } from './lib/responses'
import { rotateRefresh } from './lib/tokens'

const TOKEN_REQUESTS_PER_MINUTE = 120

/** RFC 0153 §10.2 — the token endpoint: `authorization_code` and `refresh_token`, public clients only. */
export default async (req: OauthTokenRequest): Promise<OauthTokenResponse> => {
  try {
    const definition = await requireMcp('the token endpoint')
    const prefix = settingsOf(definition).tokenPrefix
    if (await hit(`ip:${addressKey(clientAddress(req.headers))}:token`, 60, TOKEN_REQUESTS_PER_MINUTE)) {
      throw new OAuthError('slow_down', 'Too many token requests from this address.', 429)
    }
    const body = req.body
    const clientId = field(body, 'client_id')
    const grantType = field(body, 'grant_type')
    let tokens
    if (grantType === 'authorization_code') {
      tokens = await exchangeCode(
        {
          code: field(body, 'code'),
          clientId,
          redirectUri: field(body, 'redirect_uri'),
          verifier: field(body, 'code_verifier'),
          resource: field(body, 'resource'),
        },
        prefix
      )
    } else if (grantType === 'refresh_token') {
      if (!clientId) throw new OAuthError('invalid_request', 'client_id is required.')
      tokens = await rotateRefresh(field(body, 'refresh_token'), clientId, prefix)
    } else {
      throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
    }
    if (clientId) await touchClient(clientId)
    await maybePrune()
    return oauthJson(200, tokens)
  } catch (error) {
    return oauthFailure(error)
  }
}
