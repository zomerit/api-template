import { db, logger } from '@/app'
import { sql, type SQL } from 'drizzle-orm'
import { AiServiceError } from '../ai/errors'
import { requireService } from '../services'
import { loadCollections } from './collections'
import { embedTexts } from './embed'
import { SearchError } from './errors'

export type Allowed = 'all' | 'none' | string[] | { allExcept: string[] }
export type QueryOptions = {
  /** Default: every collection. */
  collections?: string[]
  /** What `allowedIds(req, 'view', …)` returns — required, so a hit is never one the person can't open. */
  allowed: Allowed
  /** Exact-match filters, ANDed. */
  metadata?: Record<string, string | number | boolean>
  /** 1–50, default 10. */
  limit?: number
}
export type Hit = {
  collection: string
  id: string
  title?: string
  url?: string
  snippet: string
  score: number
  metadata: Record<string, unknown>
}
/** `text` when the AI budget is out: exact words only, the app keeps working. */
export type SearchResult = { mode: 'hybrid' | 'text'; hits: Hit[] }

const LIST = 50
const SNIPPET = 240
const QUIET_AI_CODES = new Set([
  'budget_exhausted',
  'insufficient_balance',
  'ai_unavailable',
  'env_disabled',
  'service_paused',
  'rate_limited',
])

let pgvectorVersion: Promise<number> | null = null
function vectorVersion(): Promise<number> {
  pgvectorVersion ??= db
    .execute(sql`SELECT extversion FROM pg_extension WHERE extname = 'vector'`)
    .then((r) => {
      const [major = 0, minor = 0] = String((r.rows[0] as { extversion?: string } | undefined)?.extversion ?? '0.0')
        .split('.')
        .map(Number)
      return major + minor / 100
    })
    .catch(() => 0)
  return pgvectorVersion
}

function snippetOf(text: string, query: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  const term = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .map((w) => lower.indexOf(w))
    .find((i) => i >= 0)
  const start = term === undefined || term < 60 ? 0 : term - 60
  const cut = flat.slice(start, start + SNIPPET)
  return `${start > 0 ? '…' : ''}${cut}${start + SNIPPET < flat.length ? '…' : ''}`
}

export async function query(text: string, opts: QueryOptions): Promise<SearchResult> {
  requireService('search', 'search.query')
  const q = text.trim().slice(0, 1000)
  if (!q || opts.allowed === 'none') return { mode: 'hybrid', hits: [] }
  const limit = Math.max(1, Math.min(50, opts.limit ?? 10))
  const all = [...(await loadCollections()).keys()]
  const collections = opts.collections ?? all
  for (const c of collections)
    if (!all.includes(c)) throw new SearchError(`There is no collection "${c}" in src/search.ts.`)
  if (collections.length === 0) return { mode: 'hybrid', hits: [] }

  // drizzle's `sql` spreads an array into separate parameters, so lists are written as IN (…).
  const list = (values: string[]) =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `
    )
  const filters: SQL[] = [sql`d.collection IN (${list(collections)})`]
  const allowed = opts.allowed
  if (Array.isArray(allowed)) {
    if (allowed.length === 0) return { mode: 'hybrid', hits: [] }
    filters.push(sql`d.doc_id IN (${list(allowed.map(String))})`)
  } else if (allowed !== 'all' && allowed.allExcept.length > 0) {
    filters.push(sql`d.doc_id NOT IN (${list(allowed.allExcept.map(String))})`)
  }
  if (opts.metadata && Object.keys(opts.metadata).length)
    filters.push(sql`d.metadata @> ${JSON.stringify(opts.metadata)}::jsonb`)
  const where = sql.join(filters, sql` AND `)

  let mode: SearchResult['mode'] = 'hybrid'
  let vectorList = sql`SELECT NULL::uuid AS document_id, NULL::text AS text, NULL::bigint AS r WHERE false`
  try {
    const { model, vectors } = await embedTexts([q], 'query')
    const literal = `[${vectors[0].join(',')}]`
    vectorList = sql`
      SELECT document_id, text, row_number() OVER (ORDER BY dist) AS r FROM (
        SELECT c.document_id, c.text, c.embedding <=> ${literal}::vector AS dist
        FROM search_chunks c JOIN search_documents d ON d.id = c.document_id
        WHERE c.model = ${model} AND ${where}
        ORDER BY c.embedding <=> ${literal}::vector
        LIMIT ${LIST}
      ) nearest`
  } catch (error) {
    if (!(error instanceof AiServiceError) || !QUIET_AI_CODES.has(error.code)) throw error
    mode = 'text'
    logger.warn(`[search] searching by words only: ${error.code}`)
  }

  const statement = sql`
    WITH v AS (${vectorList}),
    t AS (
      SELECT document_id, text, row_number() OVER (ORDER BY rank DESC) AS r FROM (
        SELECT c.document_id, c.text, ts_rank_cd(c.tsv, query) AS rank
        FROM search_chunks c JOIN search_documents d ON d.id = c.document_id, websearch_to_tsquery('simple', ${q}) query
        WHERE c.tsv @@ query AND ${where}
        ORDER BY rank DESC
        LIMIT ${LIST}
      ) matched
    ),
    best AS (
      SELECT document_id, min(r) AS r, (array_agg(text ORDER BY r))[1] AS text FROM v GROUP BY document_id
      UNION ALL
      SELECT document_id, min(r) AS r, (array_agg(text ORDER BY r))[1] AS text FROM t GROUP BY document_id
    )
    SELECT d.collection, d.doc_id, d.title, d.url, d.metadata,
           sum(1.0 / (60 + b.r))::float8 AS score,
           (array_agg(b.text ORDER BY b.r))[1] AS snippet
    FROM best b JOIN search_documents d ON d.id = b.document_id
    GROUP BY d.id
    ORDER BY score DESC
    LIMIT ${limit}`

  const iterative = (await vectorVersion()) >= 0.08
  const rows = await db.transaction(async (tx) => {
    await tx.execute(sql.raw(`SET LOCAL hnsw.ef_search = ${iterative ? 100 : 200}`))
    if (iterative) await tx.execute(sql.raw(`SET LOCAL hnsw.iterative_scan = relaxed_order`))
    return (await tx.execute(statement)).rows
  })
  return {
    mode,
    hits: (
      rows as {
        collection: string
        doc_id: string
        title: string | null
        url: string | null
        metadata: Record<string, unknown>
        score: number
        snippet: string
      }[]
    ).map((r) => ({
      collection: r.collection,
      id: r.doc_id,
      title: r.title ?? undefined,
      url: r.url ?? undefined,
      snippet: snippetOf(r.snippet ?? '', q),
      score: Number(r.score),
      metadata: r.metadata ?? {},
    })),
  }
}

export function resetQueryForTests(): void {
  pgvectorVersion = null
}
