import { db } from '@/app'
import { GetSearchCollectionsRequest, GetSearchCollectionsResponse } from '@/generated'
import { sql } from 'drizzle-orm'
import { jobRuns } from '../jobs/schema'
import { loadCollections } from './collections'
import { gatewayModel } from './embed'
import { studioOnly } from './studio'

/** GET /_search/collections — each collection's size, freshness and whether a rebuild is running (RFC 0136 §9). */
export default async (req: GetSearchCollectionsRequest): Promise<GetSearchCollectionsResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const model = await gatewayModel()
  const stats = await db.execute(sql`
    SELECT d.collection,
           count(DISTINCT d.id)::int AS documents,
           count(c.id)::int AS chunks,
           max(d.indexed_at) AS last_indexed,
           count(c.id) FILTER (WHERE ${model}::text IS NOT NULL AND c.model <> ${model})::int AS stale
    FROM search_documents d LEFT JOIN search_chunks c ON c.document_id = d.id
    GROUP BY d.collection`)
  const byName = new Map(
    (
      stats.rows as {
        collection: string
        documents: number
        chunks: number
        last_indexed: Date | null
        stale: number
      }[]
    ).map((r) => [r.collection, r])
  )
  const [{ running }] = await db
    .select({ running: sql<number>`count(*)::int` })
    .from(jobRuns)
    .where(
      sql`${jobRuns.job} IN ('_search-rebuild', '_search-index') AND ${jobRuns.status} IN ('queued', 'running', 'failed')`
    )
  return {
    model: model ?? undefined,
    indexing: running > 0,
    collections: [...(await loadCollections()).keys()].map((name) => {
      const s = byName.get(name)
      return {
        name,
        documents: s?.documents ?? 0,
        chunks: s?.chunks ?? 0,
        staleChunks: s?.stale ?? 0,
        lastIndexedAt: s?.last_indexed ? new Date(s.last_indexed).getTime() : undefined,
      }
    }),
  }
}
