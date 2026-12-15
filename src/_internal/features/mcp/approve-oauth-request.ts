import { ApproveOauthRequestRequest, ApproveOauthRequestResponse, HttpResponse, HttpStatus } from '@/generated'
import { settingsOf } from './declare'
import { OAuthError } from './errors'
import { requireMcp } from './load-mcp'
import { approveRequest, ConsentError } from './lib/consent'
import { maybePrune } from './lib/prune'

/**
 * RFC 0153 §8.1 — Allow. Called by the consent page with the app's bearer session, never a cookie, so
 * no other site can approve for the person. Answers where to send the browser.
 */
export default async (req: ApproveOauthRequestRequest): Promise<ApproveOauthRequestResponse> => {
  const definition = await requireMcp('the consent page')
  try {
    const redirectUrl = await approveRequest(req.params.id, req.body.scopes, req.user, settingsOf(definition).tokenPrefix)
    await maybePrune()
    return { redirectUrl }
  } catch (error) {
    if (error instanceof ConsentError) return new HttpResponse(error.status as HttpStatus, error.message)
    if (error instanceof OAuthError) return new HttpResponse(HttpStatus.BAD_REQUEST, error.description)
    throw error
  }
}
