import { config } from '@/config'
import { HttpResponse, HttpStatus, TrySearchRequest, TrySearchResponse } from '@/generated'
import { AiServiceError } from '../ai/errors'
import { SearchError } from './errors'
import { query } from './query'
import { studioOnly } from './studio'

/** POST /_search/try — the Studio's "Try a search": titles and scores, and snippets except on Live. */
export default async (req: TrySearchRequest): Promise<TrySearchResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  try {
    const result = await query(req.body.text, {
      allowed: 'all',
      collections: req.body.collection ? [req.body.collection] : undefined,
      limit: 10,
    })
    const live = config.env === 'prod'
    return {
      mode: result.mode,
      hits: result.hits.map((h) => ({
        collection: h.collection,
        id: h.id,
        title: h.title,
        score: h.score,
        snippet: live ? undefined : h.snippet,
      })),
    }
  } catch (error) {
    if (error instanceof SearchError) return new HttpResponse(HttpStatus.NOT_FOUND, error.message)
    if (error instanceof AiServiceError) return new HttpResponse(HttpStatus.CONFLICT, error.message)
    throw error
  }
}
