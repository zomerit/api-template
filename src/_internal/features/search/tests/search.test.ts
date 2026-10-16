import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServiceTestDb, hasPgvector, type ServiceTestDb } from '../../../test/service-db'

const holder = vi.hoisted(() => ({ db: null as unknown, budgetOut: false }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/config', () => ({
  config: {
    runningOnLambda: false,
    projectName: 'acme',
    env: 'test',
    region: 'eu-central-1',
    sapilon: { isConfigured: true },
  },
}))
vi.mock('../../services', () => ({ isServiceOn: () => true, requireService: () => undefined }))
vi.mock('../../../app/monitor-reporter', () => ({ reportJobFailure: vi.fn() }))

import { sql } from 'drizzle-orm'
import { AiServiceError } from '../../ai/errors'
import { drainForTests, setJobsForTests } from '../../jobs'
import { defineCollection, search, setCollectionsForTests, setEmbedderForTests } from '../index'
import { searchChunks, searchDocuments } from '../schema'

// Deterministic "meaning": a vector per topic word, so similarity is known without a model.
const TOPICS = ['late', 'refund', 'broken', 'invoice']
const SYNONYMS: Record<string, string> = {
  delay: 'late',
  delayed: 'late',
  te: 'late',
  laat: 'late',
  money: 'refund',
  damaged: 'broken',
}
function vectorOf(text: string): number[] {
  const v = new Array(1024).fill(0)
  for (const raw of text.toLowerCase().split(/\W+/)) {
    const word = SYNONYMS[raw] ?? raw
    const i = TOPICS.indexOf(word)
    if (i >= 0) v[i] += 1
  }
  v[1023] = 0.01
  return v
}

const TICKETS = [
  { id: 't1', text: 'The parcel arrived three weeks late', status: 'open' },
  { id: 't2', text: 'Please refund my order', status: 'open' },
  { id: 't3', text: 'The vase was broken on arrival, order ORD-7781', status: 'closed' },
  { id: 't4', text: 'Question about invoice 2026-10', status: 'open' },
]

describe('AI search (RFC 0136)', async () => {
  const ready = await hasPgvector()
  let t: ServiceTestDb
  let embedCalls = 0

  beforeAll(async () => {
    if (!ready) return
    t = await createServiceTestDb(['jobs', 'search'])
    holder.db = t.db
  })
  afterAll(async () => {
    setEmbedderForTests(undefined)
    setCollectionsForTests(null)
    setJobsForTests(null)
    await t?.drop()
  })
  beforeEach(async () => {
    if (!ready) return
    embedCalls = 0
    holder.budgetOut = false
    setJobsForTests([])
    setCollectionsForTests([
      defineCollection({
        name: 'tickets',
        load: async ({ ids, after }) =>
          TICKETS.filter((tk) => (ids ? ids.includes(tk.id) : !after || tk.id > after)).map((tk) => ({
            id: tk.id,
            title: tk.id,
            text: tk.text,
            metadata: { status: tk.status },
          })),
      }),
    ])
    setEmbedderForTests(async (texts, purpose) => {
      if (purpose === 'query' && holder.budgetOut) throw new AiServiceError('budget_exhausted', 'out')
      embedCalls += texts.length
      return { model: 'fake-embed', vectors: texts.map(vectorOf) }
    })
    await t.db.delete(searchDocuments)
    await t.db.execute(sql`DELETE FROM job_runs`)
  })

  it.skipIf(!ready)('indexes in the background, finds by meaning and by exact words', async () => {
    await search.index(
      'tickets',
      TICKETS.map((tk) => tk.id)
    )
    await drainForTests()
    expect(await t.db.select().from(searchChunks)).toHaveLength(4)

    const meaning = await search.query('my delivery was delayed', { allowed: 'all' })
    expect(meaning.mode).toBe('hybrid')
    expect(meaning.hits[0].id).toBe('t1')

    const exact = await search.query('ORD-7781', { allowed: 'all' })
    expect(exact.hits[0].id).toBe('t3')
  })

  it.skipIf(!ready)('never returns a hit the person may not open, and filters metadata', async () => {
    await search.index(
      'tickets',
      TICKETS.map((tk) => tk.id)
    )
    await drainForTests()
    expect((await search.query('late refund broken invoice', { allowed: ['t2'] })).hits.map((h) => h.id)).toEqual([
      't2',
    ])
    expect((await search.query('late', { allowed: { allExcept: ['t1'] } })).hits.map((h) => h.id)).not.toContain('t1')
    expect((await search.query('late', { allowed: 'none' })).hits).toEqual([])
    const open = await search.query('broken', { allowed: 'all', metadata: { status: 'open' } })
    expect(open.hits.map((h) => h.id)).not.toContain('t3')
  })

  it.skipIf(!ready)('re-embeds only what changed, and forgets what is gone', async () => {
    await search.index('tickets', ['t1', 't2'])
    await drainForTests()
    const first = embedCalls
    await search.index('tickets', ['t1', 't2', 'gone'])
    await drainForTests()
    expect(embedCalls).toBe(first)
    await search.remove('tickets', 't2')
    expect((await t.db.select().from(searchDocuments)).map((d) => d.docId)).toEqual(['t1'])
  })

  it.skipIf(!ready)('falls back to words when the AI budget is out', async () => {
    await search.index('tickets', ['t3'])
    await drainForTests()
    holder.budgetOut = true
    const result = await search.query('ORD-7781', { allowed: 'all' })
    expect(result.mode).toBe('text')
    expect(result.hits[0].id).toBe('t3')
  })

  it.skipIf(!ready)('rebuilds a collection from its loader', async () => {
    await search.rebuild('tickets')
    await drainForTests()
    await drainForTests()
    expect(await t.db.select().from(searchDocuments)).toHaveLength(4)
  })
})
