import { HttpResponse, HttpStatus, RebuildSearchRequest, RebuildSearchResponse } from '@/generated'
import { search } from './search'
import { SearchError } from './errors'
import { studioOnly } from './studio'

/** POST /_search/rebuild — rebuild one collection, or all, in the background (RFC 0136 §9). */
export default async (req: RebuildSearchRequest): Promise<RebuildSearchResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  try {
    return await search.rebuild(req.body?.collection || undefined)
  } catch (error) {
    if (error instanceof SearchError) return new HttpResponse(HttpStatus.NOT_FOUND, error.message)
    throw error
  }
}
