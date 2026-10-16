import { db, logger } from '@/app'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { requireService } from '../services'
import { formatMailbox, normalizeAddresses } from './addresses'
import { emailConfig } from './config'
import { EmailError } from './errors'
import { htmlToText } from './html-to-text'
import { emailMessages, emailSuppressions, type EmailStatus } from './schema'
import { sesTransport, type EmailTransport } from './transport'

export type SendEmailInput = {
  to: string | string[]
  cc?: string | string[]
  bcc?: string | string[]
  subject: string
  html?: string
  text?: string
  replyTo?: string
  /** The display name and the part before the `@`. The domain is always the project's own. */
  from?: { name?: string; local?: string }
  /** A short category for the Studio: `receipt`, `invitation`. */
  tag?: string
  /** Sent at most once: a second call with the same key returns the first message. */
  dedupeKey?: string
}

export type SendEmailResult = { id: string; status: 'sent' | 'captured' | 'held' | 'suppressed' }

const MAX_RECIPIENTS = 50
const MAX_SUBJECT = 998
const MAX_BODY_BYTES = 256 * 1024
const LOCAL_PART = /^[a-z0-9][a-z0-9._-]{0,63}$/
const TAG = /^[a-z0-9][a-z0-9_-]{0,39}$/
const RETENTION_DAYS = 90
/** What counts against the daily limit: everything handed to the provider. */
const COUNTED: EmailStatus[] = ['sent', 'delivered', 'bounced', 'complained']

let transportOverride: EmailTransport | undefined
/** Test seam: replace the provider call (or `undefined` for the real one). */
export function setEmailTransportForTests(transport: EmailTransport | undefined): void {
  transportOverride = transport
}

/**
 * Sends the app's own mail (RFC 0132 §5–§6). A row is always written first, so the Studio sees
 * every message whatever happened to it: captured on the Build Server, held on Rehearsal when it
 * would reach someone outside the project, suppressed for an address that bounced, sent otherwise.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  requireService('email', 'sendEmail')
  const cfg = emailConfig()

  const to = normalizeAddresses(input.to, 'to')
  const cc = normalizeAddresses(input.cc, 'cc')
  const bcc = normalizeAddresses(input.bcc, 'bcc')
  const total = to.length + cc.length + bcc.length
  if (to.length === 0) throw new EmailError('invalid_address', 'sendEmail needs at least one address in "to".')
  if (total > MAX_RECIPIENTS) {
    throw new EmailError(
      'too_many_recipients',
      `One message can go to at most ${MAX_RECIPIENTS} people; send one per person from a background job.`
    )
  }
  const subject = (input.subject ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!subject) throw new EmailError('invalid_address', 'sendEmail needs a subject.')
  if (subject.length > MAX_SUBJECT) throw new EmailError('content_too_large', 'The subject is too long.')
  if (!input.html && !input.text) throw new EmailError('content_too_large', 'sendEmail needs html or text.')
  const html = input.html || undefined
  const text = input.text || htmlToText(html ?? '')
  if (Buffer.byteLength(html ?? '') + Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw new EmailError('content_too_large', 'The message is larger than 256 KB. Link to a file instead.')
  }
  const local = (input.from?.local ?? cfg.fromLocal).toLowerCase()
  if (!LOCAL_PART.test(local)) throw new EmailError('invalid_address', `"${local}" can't be the part before the @.`)
  const tag = input.tag && TAG.test(input.tag) ? input.tag : undefined
  const replyTo = input.replyTo ? normalizeAddresses(input.replyTo, 'replyTo')[0] : cfg.replyTo
  const fromAddress = `${local}@${cfg.domain}`
  const from = formatMailbox(input.from?.name ?? cfg.fromName, fromAddress)

  if (input.dedupeKey) {
    const [existing] = await db
      .select({ id: emailMessages.id, status: emailMessages.status })
      .from(emailMessages)
      .where(eq(emailMessages.dedupeKey, input.dedupeKey))
    if (existing) return { id: existing.id, status: publicStatus(existing.status) }
  }

  const base = {
    dedupeKey: input.dedupeKey ?? null,
    tag: tag ?? null,
    fromAddress,
    toAddresses: to,
    ccAddresses: cc,
    bccAddresses: bcc,
    subject,
  }
  const record = async (status: EmailStatus, extra: Partial<typeof emailMessages.$inferInsert> = {}) => {
    const [row] = await db
      .insert(emailMessages)
      .values({ ...base, status, ...extra })
      .onConflictDoNothing({ target: emailMessages.dedupeKey })
      .returning({ id: emailMessages.id })
    if (row) return row.id
    // A concurrent call with the same dedupe key won the insert.
    const [winner] = await db
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(eq(emailMessages.dedupeKey, input.dedupeKey!))
    return winner.id
  }

  // Suppressed addresses are dropped; with nobody left the message is recorded and not sent.
  const everyone = [...to, ...cc, ...bcc]
  const suppressed = new Set(
    (
      await db
        .select({ address: emailSuppressions.address })
        .from(emailSuppressions)
        .where(inArray(emailSuppressions.address, everyone))
    ).map((r) => r.address)
  )
  const keep = (list: string[]) => list.filter((a) => !suppressed.has(a))
  if (keep(to).length === 0) {
    const id = await record('suppressed', {
      statusDetail: `Not sent: ${[...suppressed].join(', ')} bounced or complained before.`,
    })
    return { id, status: 'suppressed' }
  }

  if (cfg.transport === 'capture') {
    const id = await record('captured', { bodyHtml: html ?? null, bodyText: text })
    logger.info(`[email] captured "${subject}" to ${to.join(', ')} — this server doesn't send mail`)
    await prune()
    return { id, status: 'captured' }
  }

  if (cfg.allowList) {
    const outside = everyone.filter((a) => !cfg.allowList!.includes(a))
    if (outside.length > 0) {
      const id = await record('held', {
        bodyHtml: html ?? null,
        bodyText: text,
        statusDetail: `Held: Rehearsal sends only to people in this project (${outside.join(', ')}).`,
      })
      return { id, status: 'held' }
    }
  }

  if (cfg.paused) throw new EmailError('sending_paused', `Sending email is paused for this app: ${cfg.paused}`)

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(emailMessages)
    .where(and(inArray(emailMessages.status, COUNTED), sql`${emailMessages.createdAt} > now() - interval '24 hours'`))
  if (count >= cfg.dailyLimit) {
    throw new EmailError(
      'daily_limit_reached',
      `This app has sent its ${cfg.dailyLimit} emails for the last 24 hours. Try again later.`
    )
  }

  const id = await record('sent')
  try {
    const { providerId } = await (transportOverride ?? sesTransport)(
      { from, to: keep(to), cc: keep(cc), bcc: keep(bcc), replyTo, subject, html, text, tag },
      cfg
    )
    await db
      .update(emailMessages)
      .set({ providerId: providerId || null, updatedAt: new Date() })
      .where(eq(emailMessages.id, id))
  } catch (error) {
    const err =
      error instanceof EmailError
        ? error
        : new EmailError('email_unavailable', 'The email could not be sent right now.')
    await db
      .update(emailMessages)
      .set({
        status: err.code === 'invalid_address' ? 'rejected' : 'failed',
        statusDetail: err.message,
        updatedAt: new Date(),
      })
      .where(eq(emailMessages.id, id))
    throw err
  }
  await prune()
  return { id, status: 'sent' }
}

function publicStatus(status: EmailStatus): SendEmailResult['status'] {
  return status === 'captured' || status === 'held' || status === 'suppressed' ? status : 'sent'
}

let lastPrune = 0
/** Retention (RFC 0132 §7 / EDD Task 2): up to 100 rows past 90 days, at most once an hour per process. */
async function prune(): Promise<void> {
  if (Date.now() - lastPrune < 3_600_000) return
  lastPrune = Date.now()
  try {
    const old = db
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(lt(emailMessages.createdAt, sql`now() - make_interval(days => ${RETENTION_DAYS})`))
      .limit(100)
    await db.delete(emailMessages).where(inArray(emailMessages.id, old))
  } catch (error) {
    logger.warn(`[email] pruning old messages failed: ${(error as Error).message}`)
  }
}
