import { beforeEach, describe, expect, it, vi } from 'vitest'

// `vi.hoisted` runs ahead of the mock factories below, which is the only way they can share state
// with the test body.
const { state, pushConfig, sendNotification, svc } = vi.hoisted(() => {
  const svc = { on: true }
  const pushConfig = { isConfigured: true, publicKey: 'pub', privateKey: 'priv', subject: 'https://app.example.com' }
  const state = {
    devices: [] as Record<string, unknown>[],
    /** Dedupe keys already claimed, as `<deviceId>:<key>`. */
    claimed: new Set<string>(),
    deletes: [] as string[],
  }
  return { state, pushConfig, sendNotification: vi.fn(), svc }
})

vi.mock('@/config', () => ({ config: { push: pushConfig } }))
vi.mock('@internal/features/services', () => ({
  requireService: (key: string, where: string) => {
    if (!svc.on) throw new Error(`${key} off: ${where}`)
  },
}))
vi.mock('web-push', () => ({ default: { sendNotification } }))

// A stand-in for the app's database: only the core query builder calls `notify` makes.
vi.mock('@/app', async () => {
  const { notificationDeliveries, notificationDevices } = await import('./schema')
  return {
    logger: { info: vi.fn(), warn: vi.fn() },
    db: {
      select: () => ({ from: () => ({ where: async () => state.devices }) }),
      insert: () => ({
        values: (row: { deviceId: string; dedupeKey: string }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              const key = `${row.deviceId}:${row.dedupeKey}`
              if (state.claimed.has(key)) return []
              state.claimed.add(key)
              return [{ id: key }]
            },
          }),
        }),
      }),
      delete: (table: unknown) => ({
        where: async () => {
          state.deletes.push(
            table === notificationDevices ? 'device' : table === notificationDeliveries ? 'delivery' : '?'
          )
        },
      }),
    },
  }
})

import { notify, resetPruneClockForTests } from './notify'

const device = (id: string) => ({
  id,
  accountId: 'a1',
  endpoint: `https://push.example.com/${id}`,
  p256dh: 'p',
  auth: 'k',
  timeZone: 'Europe/Amsterdam',
  createdAt: new Date(),
  updatedAt: new Date(),
})

beforeEach(() => {
  pushConfig.isConfigured = true
  state.devices = [device('d1'), device('d2')]
  state.claimed.clear()
  state.deletes = []
  sendNotification.mockReset().mockResolvedValue({})
  resetPruneClockForTests()
})

describe('notify', () => {
  it('pushes to every device of the account, with what the service worker shows', async () => {
    const result = await notify({ to: 'a1', title: 'Order shipped', url: '/orders/42', tag: 'o42', urgency: 'high' })

    expect(result).toEqual({ sent: 2 })
    const [subscription, payload, options] = sendNotification.mock.calls[0]
    expect(subscription).toEqual({ endpoint: 'https://push.example.com/d1', keys: { p256dh: 'p', auth: 'k' } })
    expect(JSON.parse(payload)).toEqual({
      title: 'Order shipped',
      body: '',
      url: '/orders/42',
      tag: 'o42',
      requireInteraction: false,
    })
    expect(options).toMatchObject({
      TTL: 86_400,
      urgency: 'high',
      vapidDetails: { subject: 'https://app.example.com', publicKey: 'pub', privateKey: 'priv' },
    })
  })

  it('only logs where push is not set up', async () => {
    pushConfig.isConfigured = false
    expect(await notify({ to: 'a1', title: 'Hi' })).toEqual({ sent: 0 })
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('sends a dedupe key once per device, however often it runs', async () => {
    expect(await notify({ to: 'a1', title: 'Standup', dedupeKey: 't1:09:30' })).toEqual({ sent: 2 })
    expect(await notify({ to: 'a1', title: 'Standup', dedupeKey: 't1:09:30' })).toEqual({ sent: 0 })
    expect(sendNotification).toHaveBeenCalledTimes(2)
  })

  it('sends to exactly the devices given, ignoring `to`', async () => {
    await notify({ to: 'a1', devices: [device('d9')], title: 'Hi' })
    expect(sendNotification).toHaveBeenCalledTimes(1)
    expect(sendNotification.mock.calls[0][0].endpoint).toBe('https://push.example.com/d9')
  })

  it('forgets a device the push service reports gone', async () => {
    sendNotification.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }))
    expect(await notify({ to: 'a1', title: 'Hi' })).toEqual({ sent: 1 })
    expect(state.deletes).toEqual(['device'])
  })

  it('releases the dedupe key when a push fails, so the next run retries it', async () => {
    sendNotification.mockRejectedValue(Object.assign(new Error('busy'), { statusCode: 503 }))
    await notify({ devices: [device('d1')], title: 'Hi', dedupeKey: 'k' })
    // One prune of old deliveries (the first keyed run), then the release of this one.
    expect(state.deletes).toEqual(['delivery', 'delivery'])
  })
})

describe('with Notifications off (RFC 0127)', () => {
  it('notify refuses instead of quietly sending nothing', async () => {
    svc.on = false
    try {
      await expect(notify({ title: 'Hi', to: 'a1' })).rejects.toThrow('notifications off: notify')
    } finally {
      svc.on = true
    }
  })
})
