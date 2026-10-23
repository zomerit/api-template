import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServiceTestDb, hasTestDatabase, type ServiceTestDb } from '../../../test/service-db'

const holder = vi.hoisted(() => ({ db: null as unknown, on: true, reported: [] as string[] }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/config', () => ({
  config: { runningOnLambda: false, projectName: 'acme', env: 'test', region: 'eu-central-1' },
}))
vi.mock('../../services', () => ({
  isServiceOn: (key: string) => holder.on && key === 'jobs',
  requireService: (key: string, where: string) => {
    if (!holder.on) throw Object.assign(new Error(`${key} is off: ${where}`), { code: 'service_off' })
  },
}))
vi.mock('../../../app/monitor-reporter', () => ({
  reportJobFailure: (job: string) => holder.reported.push(job),
}))

import { eq, sql } from 'drizzle-orm'
import { defineJob, setJobsForTests } from '../index'
import { jobRuns, jobSchedules } from '../schema'
import { drain, resetWorkerForTests, syncSchedules, tick } from '../worker'

const until = () => Date.now() + 10_000

describe.skipIf(!hasTestDatabase())('Background jobs worker (RFC 0133 §6)', () => {
  let t: ServiceTestDb
  const seen: string[] = []

  const echo = defineJob<{ id: string }>({ name: 'echo', run: async ({ id }) => void seen.push(id) })
  const flaky = defineJob({
    name: 'flaky',
    retries: 1,
    run: async () => {
      throw new Error('boom')
    },
  })
  const slow = defineJob({
    name: 'slow',
    timeoutSeconds: 1,
    retries: 0,
    run: () => new Promise((r) => setTimeout(r, 3000)),
  })
  let overlap = 0
  let maxOverlap = 0
  const single = defineJob({
    name: 'single',
    concurrency: 1,
    run: async () => {
      overlap++
      maxOverlap = Math.max(maxOverlap, overlap)
      await new Promise((r) => setTimeout(r, 50))
      overlap--
    },
  })
  const digest = defineJob({
    name: 'digest',
    schedule: { cron: '0 9 * * *', timeZone: 'Europe/Amsterdam' },
    run: async () => void seen.push('digest'),
  })

  beforeAll(async () => {
    t = await createServiceTestDb(['jobs'])
    holder.db = t.db
  })
  afterAll(async () => {
    setJobsForTests(null)
    await t?.drop()
  })
  beforeEach(async () => {
    holder.on = true
    holder.reported.length = 0
    seen.length = 0
    resetWorkerForTests()
    setJobsForTests([echo, flaky, slow, single, digest])
    await t.db.delete(jobRuns)
    await t.db.delete(jobSchedules)
  })

  const runs = () => t.db.select().from(jobRuns)

  it('runs a queued job, and a dedupe key queues once', async () => {
    const a = await echo.run({ id: 'a' }, { dedupeKey: 'k1' })
    const b = await echo.run({ id: 'a' }, { dedupeKey: 'k1' })
    expect(b.runId).toBe(a.runId)
    await drain({ slots: 3, deadline: until() })
    expect(seen).toEqual(['a'])
    expect((await runs())[0]).toMatchObject({ status: 'succeeded', attempt: 1 })
  })

  it('waits for a delay', async () => {
    await echo.run({ id: 'later' }, { delay: '10 minutes' })
    await drain({ slots: 3, deadline: until() })
    expect(seen).toEqual([])
  })

  it('never runs one row twice from two drains at once', async () => {
    for (let i = 0; i < 20; i++) await echo.run({ id: String(i) })
    await Promise.all([drain({ slots: 4, deadline: until() }), drain({ slots: 4, deadline: until() })])
    expect(seen.sort()).toEqual(Array.from({ length: 20 }, (_, i) => String(i)).sort())
  })

  it('retries with backoff, then goes dead and reports it', async () => {
    await flaky.run()
    await drain({ slots: 1, deadline: until() })
    let [run] = await runs()
    expect(run).toMatchObject({ status: 'failed', attempt: 1, lastError: 'boom' })
    expect(run.runAt.getTime()).toBeGreaterThan(Date.now() + 20_000)
    // Due by the database's clock, as the worker judges it (`run_at <= now()`): Postgres in Docker
    // can run a little behind this process, and a `new Date()` here was then not yet due.
    await t.db
      .update(jobRuns)
      .set({ runAt: sql`now()` })
      .where(eq(jobRuns.id, run.id))
    await drain({ slots: 1, deadline: until() })
    ;[run] = await runs()
    expect(run).toMatchObject({ status: 'dead', attempt: 2 })
    expect(holder.reported).toEqual(['flaky'])
  })

  it('fails a run that passes its timeout', async () => {
    await slow.run()
    await drain({ slots: 1, deadline: until() })
    expect((await runs())[0]).toMatchObject({ status: 'dead', lastError: 'Timed out after 1 seconds' })
  })

  it('retries a run whose worker died (its lease expired)', async () => {
    await echo.run({ id: 'orphan' })
    await t.db.update(jobRuns).set({ status: 'running', attempt: 1, lockedUntil: new Date(Date.now() - 1000) })
    await drain({ slots: 1, deadline: until() })
    expect(seen).toEqual(['orphan'])
  })

  it('never overlaps a concurrency-1 job', async () => {
    for (let i = 0; i < 4; i++) await single.run()
    for (let i = 0; i < 6 && (await runs()).some((r) => r.status !== 'succeeded'); i++) {
      await t.db
        .update(jobRuns)
        .set({ runAt: sql`now()` })
        .where(eq(jobRuns.status, 'queued'))
      await drain({ slots: 4, deadline: until() })
    }
    expect(maxOverlap).toBe(1)
    expect((await runs()).every((r) => r.status === 'succeeded')).toBe(true)
  })

  it('syncs schedules, runs a missed slot once and moves to the next one', async () => {
    await syncSchedules()
    const [row] = await t.db.select().from(jobSchedules)
    expect(row).toMatchObject({ job: 'digest', cron: '0 9 * * *', timeZone: 'Europe/Amsterdam', paused: false })
    // The server slept through three slots.
    await t.db.update(jobSchedules).set({ nextRunAt: new Date(Date.now() - 3 * 86_400_000) })
    expect(await tick()).toBe(1)
    expect(await tick()).toBe(0)
    const [after] = await t.db.select().from(jobSchedules)
    expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now())
    await drain({ slots: 1, deadline: until() })
    expect(seen).toEqual(['digest'])
  })

  it('keeps 09:00 Amsterdam at 09:00 local across the clock change', async () => {
    const { nextSlot } = await import('../schedule')
    const schedule = { cron: '0 9 * * *', timeZone: 'Europe/Amsterdam' }
    expect(nextSlot(schedule, new Date('2026-10-24T12:00:00Z')).toISOString()).toBe('2026-10-25T08:00:00.000Z')
    expect(nextSlot(schedule, new Date('2026-10-25T12:00:00Z')).toISOString()).toBe('2026-10-26T08:00:00.000Z')
  })

  it('throws while the service is off', async () => {
    holder.on = false
    await expect(echo.run({ id: 'x' })).rejects.toMatchObject({ code: 'service_off' })
  })
})
