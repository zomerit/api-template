import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app', () => ({ db: {}, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/config', () => ({
  config: { runningOnLambda: false, projectName: 'acme', env: 'test', region: 'eu-central-1' },
}))

import { backoffMs } from './backoff'
import { defineJob } from './define-job'
import { durationMs } from './duration'
import { describeSchedule } from './schedule'

describe('defineJob', () => {
  it('refuses bad names, limits and schedules', () => {
    expect(() => defineJob({ name: 'Bad Name', run: async () => {} })).toThrow(/can't be a job name/)
    expect(() => defineJob({ name: 'x-job', retries: 11, run: async () => {} })).toThrow(/0 to 10/)
    expect(() => defineJob({ name: 'x-job', timeoutSeconds: 901, run: async () => {} })).toThrow(/split longer work/)
    expect(() => defineJob({ name: 'x-job', schedule: { every: '30 seconds' }, run: async () => {} })).toThrow(
      /1 minute/
    )
    expect(() => defineJob({ name: 'x-job', schedule: { cron: '0 9 * *' }, run: async () => {} })).toThrow(
      /five fields/
    )
  })

  it('refuses a payload over 64 KB before touching the queue', async () => {
    const job = defineJob<{ blob: string }>({ name: 'big', run: async () => {} })
    await expect(job.run({ blob: 'x'.repeat(70_000) })).rejects.toThrow(/over 64 KB/)
  })
})

describe('schedules in words', () => {
  it('reads common schedules the way an owner would', () => {
    expect(describeSchedule({ cron: '0 9 * * 1', timeZone: 'Europe/Amsterdam' })).toBe(
      'Every Monday at 09:00, Amsterdam time'
    )
    expect(describeSchedule({ cron: '30 7 * * *' })).toBe('Every day at 07:30, UTC')
    expect(describeSchedule({ cron: '*/15 * * * *' })).toBe('Every 15 minutes')
    expect(describeSchedule({ every: '1 hour' })).toBe('Every hour')
    expect(describeSchedule({ every: '15 minutes' })).toBe('Every 15 minutes')
  })
})

describe('durations and backoff', () => {
  it('parses durations', () => {
    expect(durationMs('10 minutes')).toBe(600_000)
    expect(durationMs('1 day')).toBe(86_400_000)
    expect(() => durationMs('soon')).toThrow()
  })

  it('backs off 30 s, 2 min, 10 min, 30 min, then hourly', () => {
    const mid = () => 0.5
    expect([1, 2, 3, 4, 5, 9].map((a) => backoffMs(a, mid))).toEqual([
      30_000, 120_000, 600_000, 1_800_000, 3_600_000, 3_600_000,
    ])
  })
})
