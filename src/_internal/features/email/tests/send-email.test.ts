import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServiceTestDb, hasTestDatabase, type ServiceTestDb } from '../../../test/service-db'

const holder = vi.hoisted(() => ({ db: null as unknown, on: true }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/config', () => ({ config: { ssmParams: {}, env: 'test', region: 'eu-central-1', projectName: 'acme' } }))
vi.mock('../../services', () => ({
  requireService: (key: string, where: string) => {
    if (!holder.on) throw Object.assign(new Error(`${key} is off: ${where}`), { code: 'service_off' })
  },
}))

import { eq } from 'drizzle-orm'
import { setEmailConfigForTests } from '../config'
import { applySesEvent } from '../events'
import { emailMessages, emailSuppressions } from '../schema'
import { sendEmail, setEmailTransportForTests } from '../send-email'

describe.skipIf(!hasTestDatabase())('sendEmail (RFC 0132 §5–§7)', () => {
  let t: ServiceTestDb
  const sent: { to: string[]; from: string; subject: string }[] = []

  beforeAll(async () => {
    t = await createServiceTestDb(['email'])
    holder.db = t.db
  })
  afterAll(async () => {
    setEmailTransportForTests(undefined)
    setEmailConfigForTests(undefined)
    await t?.drop()
  })
  beforeEach(async () => {
    holder.on = true
    sent.length = 0
    await t.db.delete(emailSuppressions)
    await t.db.delete(emailMessages)
    setEmailConfigForTests({ transport: 'ses', configSet: 'acme-prod-app-mail', domain: 'acme.com', fromName: 'Acme' })
    setEmailTransportForTests(async (message) => {
      sent.push({ to: message.to, from: message.from, subject: message.subject })
      return { providerId: `p-${sent.length}` }
    })
  })

  const rows = () => t.db.select().from(emailMessages)

  it('sends, from the project domain, and records the provider id', async () => {
    const result = await sendEmail({
      to: 'Jo@Example.com',
      subject: 'Hi',
      html: '<p>Hello <a href="https://x.io">there</a></p>',
    })
    expect(result.status).toBe('sent')
    expect(sent).toEqual([{ to: ['jo@example.com'], from: '"Acme" <no-reply@acme.com>', subject: 'Hi' }])
    const [row] = await rows()
    expect(row).toMatchObject({ status: 'sent', providerId: 'p-1', bodyHtml: null, bodyText: null })
  })

  it('captures on a server without sending set up, keeping the bodies for the preview', async () => {
    setEmailConfigForTests({ transport: 'capture' })
    const result = await sendEmail({ to: 'jo@example.com', subject: 'Hi', text: 'Hello' })
    expect(result.status).toBe('captured')
    expect(sent).toEqual([])
    expect((await rows())[0]).toMatchObject({ status: 'captured', bodyText: 'Hello' })
  })

  it('holds on Rehearsal when anyone is outside the project', async () => {
    setEmailConfigForTests({ transport: 'ses', configSet: 'x', allowList: ['owner@acme.com'] })
    expect((await sendEmail({ to: 'owner@acme.com', subject: 'Ok', text: 'x' })).status).toBe('sent')
    expect((await sendEmail({ to: ['owner@acme.com', 'customer@gmail.com'], subject: 'No', text: 'x' })).status).toBe(
      'held'
    )
    expect(sent.map((s) => s.subject)).toEqual(['Ok'])
  })

  it('sends a dedupe key once', async () => {
    const a = await sendEmail({ to: 'jo@example.com', subject: 'Receipt', text: 'x', dedupeKey: 'receipt:1' })
    const b = await sendEmail({ to: 'jo@example.com', subject: 'Receipt', text: 'x', dedupeKey: 'receipt:1' })
    expect(b.id).toBe(a.id)
    expect(sent).toHaveLength(1)
  })

  it('skips suppressed addresses, and records a message with nobody left as suppressed', async () => {
    await t.db.insert(emailSuppressions).values({ address: 'gone@example.com', reason: 'bounce' })
    expect((await sendEmail({ to: 'gone@example.com', subject: 'x', text: 'x' })).status).toBe('suppressed')
    await sendEmail({ to: ['gone@example.com', 'jo@example.com'], subject: 'y', text: 'x' })
    expect(sent).toEqual([expect.objectContaining({ to: ['jo@example.com'] })])
  })

  it('stops at the daily limit', async () => {
    setEmailConfigForTests({ transport: 'ses', configSet: 'x', dailyLimit: 2 })
    await sendEmail({ to: 'a@example.com', subject: '1', text: 'x' })
    await sendEmail({ to: 'a@example.com', subject: '2', text: 'x' })
    await expect(sendEmail({ to: 'a@example.com', subject: '3', text: 'x' })).rejects.toMatchObject({
      code: 'daily_limit_reached',
    })
  })

  it('leaves a failed row when the provider fails', async () => {
    const { EmailError } = await import('../errors')
    setEmailTransportForTests(async () => {
      throw new EmailError('sending_paused', 'paused')
    })
    await expect(sendEmail({ to: 'a@example.com', subject: 'x', text: 'x' })).rejects.toMatchObject({
      code: 'sending_paused',
    })
    expect((await rows())[0]).toMatchObject({ status: 'failed', statusDetail: 'paused' })
  })

  it('validates addresses, recipients and size', async () => {
    await expect(sendEmail({ to: 'not-an-address', subject: 'x', text: 'x' })).rejects.toMatchObject({
      code: 'invalid_address',
    })
    const many = Array.from({ length: 51 }, (_, i) => `p${i}@example.com`)
    await expect(sendEmail({ to: many, subject: 'x', text: 'x' })).rejects.toMatchObject({
      code: 'too_many_recipients',
    })
    await expect(sendEmail({ to: 'a@example.com', subject: 'x', text: 'x'.repeat(300_000) })).rejects.toMatchObject({
      code: 'content_too_large',
    })
    await expect(
      sendEmail({ to: 'a@example.com', subject: 'x', text: 'x', from: { local: 'Bad Local' } })
    ).rejects.toMatchObject({
      code: 'invalid_address',
    })
  })

  it('throws while the service is off', async () => {
    holder.on = false
    await expect(sendEmail({ to: 'a@example.com', subject: 'x', text: 'x' })).rejects.toMatchObject({
      code: 'service_off',
    })
  })

  it('applies delivery events in order, and suppresses on a hard bounce or complaint', async () => {
    const { id } = await sendEmail({ to: 'jo@example.com', subject: 'x', text: 'x' })
    const providerId = (await t.db.select().from(emailMessages).where(eq(emailMessages.id, id)))[0].providerId!
    await applySesEvent({
      eventType: 'Bounce',
      mail: { messageId: providerId },
      bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'Jo@example.com' }] },
    })
    await applySesEvent({ eventType: 'Delivery', mail: { messageId: providerId } })
    expect((await rows())[0]).toMatchObject({ status: 'bounced', statusDetail: 'Permanent' })
    expect(await t.db.select().from(emailSuppressions)).toEqual([
      expect.objectContaining({ address: 'jo@example.com', reason: 'bounce' }),
    ])
  })
})
