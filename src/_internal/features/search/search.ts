import { db } from '@/app'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { jobRuns } from '../jobs/schema'
import { requireService } from '../services'
import { loadCollections } from './collections'
import { SearchError } from './errors'
import { indexJob, rebuildJob } from './index-job'
import { query } from './query'
import { searchDocuments } from './schema'

const asList = (id: string | string[]) => (Array.isArray(id) ? id : [id]).map(String)

async function assertCollection(name: string): Promise<void> {
  if (!(await loadCollections()).has(name)) throw new SearchError(`There is no collection "${name}" in src/search.ts.`)
}

export const search = {
  /**
   * After a save: (re)index these documents in the background. A run for exactly these ids that
   * hasn't started yet already covers the change, so a burst of saves queues one job.
   */
  async index(collection: string, id: string | string[]): Promise<void> {
    requireService('search', 'search.index')
    await assertCollection(collection)
    const ids = [...new Set(asList(id))].sort()
    for (let i = 0; i < ids.length; i += 100) {
      const payload = { collection, ids: ids.slice(i, i + 100) }
      const [waiting] = await db
        .select({ id: jobRuns.id })
        .from(jobRuns)
        .where(
          and(
            eq(jobRuns.job, indexJob.name),
            eq(jobRuns.status, 'queued'),
            sql`${jobRuns.payload} = ${JSON.stringify(payload)}::jsonb`
          )
        )
        .limit(1)
      if (!waiting) await indexJob.run(payload)
    }
  },
  /** After a delete: forget these documents now (no AI call). */
  async remove(collection: string, id: string | string[]): Promise<void> {
    requireService('search', 'search.remove')
    await db
      .delete(searchDocuments)
      .where(and(eq(searchDocuments.collection, collection), inArray(searchDocuments.docId, asList(id))))
  },
  /** Rebuild a collection (or every one) from what its `load` returns. */
  async rebuild(collection?: string): Promise<{ runId: string }> {
    requireService('search', 'search.rebuild')
    if (collection) await assertCollection(collection)
    return rebuildJob.run({ collection })
  },
  query,
}
