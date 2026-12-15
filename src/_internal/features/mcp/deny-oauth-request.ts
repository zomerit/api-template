import { DenyOauthRequestRequest, DenyOauthRequestResponse, HttpResponse, HttpStatus } from '@/generated'
import { requireMcp } from './load-mcp'
import { ConsentError, denyRequest } from './lib/consent'

/** RFC 0153 §8.1 — Cancel: the client hears `access_denied`. */
export default async (req: DenyOauthRequestRequest): Promise<DenyOauthRequestResponse> => {
  await requireMcp('the consent page')
  try {
    return { redirectUrl: await denyRequest(req.params.id) }
  } catch (error) {
    if (error instanceof ConsentError) return new HttpResponse(error.status as HttpStatus, error.message)
    throw error
  }
}
