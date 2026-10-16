import { db, logger } from '@/app'
import { eq, sql } from 'drizzle-orm'
import express, { type Express, type Request, type Response } from 'express'
import { emailConfig } from './config'
import { emailMessages, emailSuppressions, type EmailStatus } from './schema'
import { isSnsUrl, parseSnsMessage, verifySnsMessage } from './sns-signature'

export const EMAIL_EVENTS_ROUTE = '/api/_email/events'

type SesEvent = {
  eventType?: string
  notificationType?: string
  mail?: { messageId?: string }
  bounce?: { bounceType?: string; bounceSubType?: string; bouncedRecipients?: { emailAddress?: string }[] }
  complaint?: { complainedRecipients?: { emailAddress?: string }[]; complaintFeedbackType?: string }
  reject?: { reason?: string }
  failure?: { errorMessage?: string }
  deliveryDelay?: { delayType?: string }
}

// A later event never moves a message back: delivered never hides a bounce, nor a bounce a complaint.
const RANK: Partial<Record<EmailStatus, number>> = {
  sent: 1,
  delivered: 2,
  bounced: 3,
  complained: 4,
  rejected: 5,
  failed: 5,
}

/**
 * The SES events the app-mail configuration set publishes to SNS (RFC 0132 §7), delivered over
 * HTTPS. A raw route outside the OpenAPI contract, mounted ahead of the JSON parser: SNS posts
 * `text/plain`. It authenticates by SNS's signature and the topic, never by a session.
 */
export function registerEmailEventRoute(app: Express): void {
  app.post(EMAIL_EVENTS_ROUTE, express.text({ type: '*/*', limit: '256kb' }), async (req: Request, res: Response) => {
    try {
      const status = await handleSnsDelivery(typeof req.body === 'string' ? req.body : '')
      res.status(status).end()
    } catch (error) {
      logger.error(`[email] event handling failed: ${(error as Error).message}`)
      res.status(500).end()
    }
  })
}

/** Handles one SNS delivery; returns the HTTP status to answer. Exported for tests. */
export async function handleSnsDelivery(body: string): Promise<number> {
  const message = parseSnsMessage(body)
  if (!message) return 400
  const topic = emailConfig().eventsTopicArn
  if (!topic || message.TopicArn !== topic) return 403
  if (!(await verifySnsMessage(message))) return 403

  if (message.Type === 'SubscriptionConfirmation') {
    if (!isSnsUrl(message.SubscribeURL)) return 403
    const response = await fetch(message.SubscribeURL!, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) logger.warn(`[email] confirming the events subscription answered ${response.status}`)
    return 204
  }
  if (message.Type !== 'Notification') return 204

  let event: SesEvent
  try {
    event = JSON.parse(message.Message) as SesEvent
  } catch {
    return 204
  }
  await applySesEvent(event)
  return 204
}

export async function applySesEvent(event: SesEvent): Promise<void> {
  const providerId = event.mail?.messageId
  if (!providerId) return
  const [row] = await db.select().from(emailMessages).where(eq(emailMessages.providerId, providerId))
  if (!row) return

  const type = event.eventType ?? event.notificationType
  let next: EmailStatus | null = null
  let detail: string | null = null
  const suppress: { address: string; reason: string }[] = []

  switch (type) {
    case 'Delivery':
      next = 'delivered'
      break
    case 'Bounce': {
      next = 'bounced'
      const permanent = event.bounce?.bounceType === 'Permanent'
      detail = `${event.bounce?.bounceType ?? 'Bounce'}${event.bounce?.bounceSubType ? ` (${event.bounce.bounceSubType})` : ''}`
      if (permanent) {
        for (const r of event.bounce?.bouncedRecipients ?? []) {
          if (r.emailAddress) suppress.push({ address: r.emailAddress.toLowerCase(), reason: 'bounce' })
        }
      }
      break
    }
    case 'Complaint':
      next = 'complained'
      detail = event.complaint?.complaintFeedbackType ?? 'Marked as spam'
      for (const r of event.complaint?.complainedRecipients ?? []) {
        if (r.emailAddress) suppress.push({ address: r.emailAddress.toLowerCase(), reason: 'complaint' })
      }
      break
    case 'Reject':
      next = 'rejected'
      detail = event.reject?.reason ?? 'Rejected'
      break
    case 'Rendering Failure':
    case 'RenderingFailure':
      next = 'rejected'
      detail = event.failure?.errorMessage ?? 'The message could not be rendered'
      break
    case 'DeliveryDelay':
      detail = `Delayed (${event.deliveryDelay?.delayType ?? 'unknown'})`
      break
    default:
      return
  }

  if (next && (RANK[next] ?? 0) > (RANK[row.status] ?? 0)) {
    await db
      .update(emailMessages)
      .set({ status: next, statusDetail: detail, updatedAt: new Date() })
      .where(eq(emailMessages.id, row.id))
  } else if (!next && detail) {
    await db
      .update(emailMessages)
      .set({ statusDetail: detail, updatedAt: new Date() })
      .where(eq(emailMessages.id, row.id))
  }
  for (const s of suppress) {
    await db
      .insert(emailSuppressions)
      .values({ address: s.address, reason: s.reason, messageId: row.id })
      .onConflictDoUpdate({
        target: emailSuppressions.address,
        set: { reason: s.reason, messageId: row.id, createdAt: sql`now()` },
      })
  }
}
