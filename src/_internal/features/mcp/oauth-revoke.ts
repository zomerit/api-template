import { OauthRevokeRequest, OauthRevokeResponse } from '@/generated'
import { requireMcp } from './load-mcp'
import { field, oauthFailure, oauthJson } from './lib/responses'
import { revokePresented } from './lib/tokens'

/** RFC 7009 — always 200: a client learns nothing about tokens that aren't its own. */
export default async (req: OauthRevokeRequest): Promise<OauthRevokeResponse> => {
  try {
    await requireMcp('the revocation endpoint')
    await revokePresented(field(req.body, 'token'))
    return oauthJson(200, {})
  } catch (error) {
    return oauthFailure(error)
  }
}
