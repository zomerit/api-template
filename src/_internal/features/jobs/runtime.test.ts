import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app', () => ({ db: {}, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/config', () => ({
  config: { runningOnLambda: false, projectName: 'acme', env: 'test', region: 'eu-central-1' },
}))
vi.mock('../services', () => ({ isServiceOn: () => true }))
vi.mock('./worker', () => ({
  drain: vi.fn(async () => ({ ran: 0, succeeded: 0, failed: 0, dead: 0, scheduled: 0 })),
  syncSchedules: vi.fn(async () => {}),
}))

import { startJobLoop } from './runtime'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('startJobLoop', () => {
  it('leaves no abort listener behind on its stop signal between polls', async () => {
    vi.useFakeTimers()
    let live = 0
    const add = EventTarget.prototype.addEventListener
    const remove = EventTarget.prototype.removeEventListener
    vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, type, ...rest) {
      if (type === 'abort') live++
      return add.call(this, type, ...rest)
    })
    vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (
      this: EventTarget,
      type,
      ...rest
    ) {
      if (type === 'abort') live--
      return remove.call(this, type, ...rest)
    })

    const loop = startJobLoop()
    for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(1_000)

    // Only the current wait's listener — before the fix there was one per poll (~30).
    expect(live).toBeLessThanOrEqual(1)
    await loop.stop()
  })
})
