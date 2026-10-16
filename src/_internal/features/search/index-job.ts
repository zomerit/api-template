import { createHash } from 'node:crypto'
import { db, logger } from '@/app'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { defineInternalJob } from '../jobs/define-job'
import { chunkText } from './chunk'
import { loadCollections, type SearchDoc } from './collections'
import { embedTexts, gatewayModel } from './embed'
import { searchChunks, searchDocuments } from './schema'

// RFC 0136 §5, §8 — the platform's own jobs: (re)index some documents, rebuild a collection, and a
// quarter-hourly check that builds an empty index and rebuilds after the embedding model changed.

const PAGE = 100

const hashOf = (doc: SearchDoc) =>
  createHash('sha256')
    .update(JSON.stringify([doc.title ?? '', doc.text, doc.url ?? '', doc.metadata ?? {}]))
    .digest('hex')

/** Index these ids of a collection: load them, drop the ones gone, embed only what changed. */
export async function indexDocuments(
  collectionName: string,
  ids: string[]
): Promise<{ indexed: number; removed: number }> {
  const collection = (await loadCollections()).get(collectionName)
  if (!collection || ids.length === 0) return { indexed: 0, removed: 0 }
  const docs = (await collection.load({ ids })).filter(
    (d) => d && typeof d.id === 'string' && typeof d.text === 'string'
  )
  const returned = new Set(docs.map((d) => String(d.id)))
  const gone = ids.filter((id) => !returned.has(id))
  if (gone.length)
    await db
      .delete(searchDocuments)
      .where(and(eq(searchDocuments.collection, collectionName), inArray(searchDocuments.docId, gone)))

  const model = await gatewayModel()
  const existing = docs.length
    ? await db
        .select({
          docId: searchDocuments.docId,
          hash: searchDocuments.contentHash,
          model: sql<
            string | null
          >`(SELECT c.model FROM search_chunks c WHERE c.document_id = "search_documents"."id" LIMIT 1)`,
        })
        .from(searchDocuments)
        .where(and(eq(searchDocuments.collection, collectionName), inArray(searchDocuments.docId, [...returned])))
    : []
  const known = new Map(existing.map((e) => [e.docId, e]))
  const changed = docs.filter((d) => {
    const prior = known.get(String(d.id))
    return !prior || prior.hash !== hashOf(d) || (model !== null && prior.model !== model)
  })
  if (changed.length === 0) return { indexed: 0, removed: gone.length }

  const chunked = changed.map((doc) => ({ doc, chunks: chunkText(doc.title, doc.text) }))
  const { model: used, vectors } = await embedTexts(
    chunked.flatMap((c) => c.chunks),
    'document'
  )
  let at = 0
  for (const { doc, chunks } of chunked) {
    const own = vectors.slice(at, at + chunks.length)
    at += chunks.length
    await db.transaction(async (tx) => {
      const values = {
        collection: collectionName,
        docId: String(doc.id),
        title: doc.title ?? null,
        url: doc.url ?? null,
        metadata: doc.metadata ?? {},
        contentHash: hashOf(doc),
        indexedAt: new Date(),
      }
      const [row] = await tx
        .insert(searchDocuments)
        .values(values)
        .onConflictDoUpdate({ target: [searchDocuments.collection, searchDocuments.docId], set: values })
        .returning({ id: searchDocuments.id })
      await tx.delete(searchChunks).where(eq(searchChunks.documentId, row.id))
      await tx
        .insert(searchChunks)
        .values(
          chunks.map((text, ordinal) => ({ documentId: row.id, ordinal, text, embedding: own[ordinal], model: used }))
        )
    })
  }
  return { indexed: changed.length, removed: gone.length }
}

export const indexJob = defineInternalJob<{ collection: string; ids: string[] }>({
  name: '_search-index',
  retries: 5,
  timeoutSeconds: 300,
  run: async ({ collection, ids }) => {
    await indexDocuments(collection, ids)
  },
})

export const rebuildJob = defineInternalJob<{ collection?: string }>({
  name: '_search-rebuild',
  retries: 3,
  timeoutSeconds: 900,
  run: async ({ collection }, ctx) => {
    const collections = await loadCollections()
    const names = collection ? [collection] : [...collections.keys()]
    for (const name of names) {
      const c = collections.get(name)
      if (!c) continue
      let after: string | undefined
      for (let page = 0; page < 10_000 && !ctx.signal.aborted; page++) {
        const docs = await c.load({ after })
        if (docs.length === 0) break
        const ids = docs.map((d) => String(d.id))
        await indexJob.run({ collection: name, ids }, { dedupeKey: `search:rebuild:${ctx.runId}:${name}:${page}` })
        after = ids[ids.length - 1]
        if (docs.length < PAGE) break
      }
    }
  },
})

/** Builds an empty index, and rebuilds once after the gateway's model changed. */
export const maintainJob = defineInternalJob({
  name: '_search-maintain',
  retries: 0,
  schedule: { every: '15 minutes' },
  run: async () => {
    const collections = await loadCollections()
    if (collections.size === 0) return
    const [{ documents }] = await db.select({ documents: sql<number>`count(*)::int` }).from(searchDocuments)
    if (documents === 0) {
      await rebuildJob.run({}, { dedupeKey: 'search:initial' })
      return
    }
    const model = await gatewayModel()
    if (!model) return
    const [stale] = await db
      .select({ id: searchChunks.id })
      .from(searchChunks)
      .where(sql`${searchChunks.model} <> ${model}`)
      .limit(1)
    if (stale) {
      logger.info(`[search] the embedding model is now ${model}: rebuilding the index`)
      await rebuildJob.run({}, { dedupeKey: `search:model:${model}` })
    }
  },
})
