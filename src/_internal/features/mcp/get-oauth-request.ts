import { GetOauthRequestRequest, GetOauthRequestResponse, HttpResponse, HttpStatus } from '@/generated'
import { requireMcp } from './load-mcp'
import { ConsentError, describeRequest } from './lib/consent'

/** RFC 0153 §8.1 — what the consent page shows about a waiting authorization. */
export default async (req: GetOauthRequestRequest): Promise<GetOauthRequestResponse> => {
  const definition = await requireMcp('the consent page')
  try {
    return await describeRequest(req.params.id, definition)
  } catch (error) {
    if (error instanceof ConsentError) return new HttpResponse(error.status as HttpStatus, error.message)
    throw error
  }
}
