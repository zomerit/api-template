import { db } from '@/app'
import { GetEmailUsageRequest, GetEmailUsageResponse } from '@/generated'
import { and, inArray, sql } from 'drizzle-orm'
import { emailConfig } from './config'
import { emailMessages } from './schema'
import { studioOnly } from './studio'

/** GET /_email/usage — today's count against the limit, and a pause if Zomerit set one (RFC 0132 §8). */
export default async (req: GetEmailUsageRequest): Promise<GetEmailUsageResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const cfg = emailConfig()
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(emailMessages)
    .where(
      and(
        inArray(emailMessages.status, ['sent', 'delivered', 'bounced', 'complained']),
        sql`${emailMessages.createdAt} > now() - interval '24 hours'`
      )
    )
  return { last24h: count, dailyLimit: cfg.dailyLimit, transport: cfg.transport, paused: cfg.paused }
}
