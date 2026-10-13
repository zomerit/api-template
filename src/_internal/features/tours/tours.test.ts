import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createScratchDatabase, databaseReachable } from '../access/test-support'

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
}))
vi.mock('@/generated', async () => ({
  HttpResponse: (await import('../../http-core')).HttpResponse,
  HttpStatus: (await import('../../http-status-codes')).HttpStatus,
}))

import getTourProgress from './get-tour-progress'
import putTourProgress from './put-tour-progress'

type Status = 'started' | 'completed' | 'skipped' | 'declined'

function put(acc: string, tourId: string, body: { version?: number; status: Status; step?: string | null }) {
  return putTourProgress({
    user: { acc },
    params: { tourId },
    body: { version: 1, variant: 'desktop', ...body },
  } as unknown as Parameters<typeof putTourProgress>[0])
}

async function get(acc: string) {
  const result = await getTourProgress({ user: { acc } } as unknown as Parameters<typeof getTourProgress>[0])
  return (result as { items: { tourId: string; status: Status; step: string | null; version: number }[] }).items
}

describe.skipIf(!databaseReachable)('tours plugin (RFC 0126)', () => {
  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>
  const alice = randomUUID()
  const bob = randomUUID()

  beforeAll(async () => {
    scratch = await createScratchDatabase()
    holder.db = scratch.db
  })
  afterAll(async () => {
    await scratch?.drop()
  })

  it('put inserts, and get returns only the caller’s rows', async () => {
    expect(await put(alice, 'studio-first-run', { status: 'started', step: 'agent' })).toMatchObject({ status: 204 })
    await put(bob, 'users-page', { status: 'declined' })
    const rows = await get(alice)
    expect(rows).toEqual([
      expect.objectContaining({ tourId: 'studio-first-run', status: 'started', step: 'agent', version: 1 }),
    ])
  })

  it('a second put updates in place and keeps when the person first met the tour', async () => {
    const { rows: before } = await scratch.pool.query(
      `select created_at from tour_progress where account_id = $1 and tour_id = 'studio-first-run'`,
      [alice]
    )
    await put(alice, 'studio-first-run', { status: 'completed', step: 'help', version: 2 })
    const { rows: after } = await scratch.pool.query(
      `select created_at, status, version from tour_progress where account_id = $1 and tour_id = 'studio-first-run'`,
      [alice]
    )
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ status: 'completed', version: 2 })
    expect(after[0].created_at.getTime()).toBe(before[0].created_at.getTime())
  })

  it('another account’s put never touches the first’s row', async () => {
    await put(bob, 'studio-first-run', { status: 'skipped', step: 'preview' })
    expect((await get(alice))[0]).toMatchObject({ status: 'completed' })
    expect((await get(bob)).map((r) => r.tourId).sort()).toEqual(['studio-first-run', 'users-page'])
  })

  it('the database refuses an unknown status', async () => {
    await expect(
      scratch.pool.query(
        `insert into tour_progress (account_id, tour_id, status, variant) values ($1, 'x', 'bogus', 'desktop')`,
        [alice]
      )
    ).rejects.toThrow(/tour_progress_status_check/)
  })
})
