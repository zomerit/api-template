import { db } from '@/app'
import { HttpResponse, HttpStatus, ListEmailMessagesRequest, ListEmailMessagesResponse } from '@/generated'
import { and, desc, eq, lt, type SQL } from 'drizzle-orm'
import { maskAddress } from './addresses'
import { emailConfig } from './config'
import { emailMessages, emailStatus, type EmailStatus } from './schema'
import { studioOnly } from './studio'

const PAGE = 50

/** GET /_email/messages — the Studio's Sent mail list, newest first (RFC 0132 §9). Masked on Live. */
export default async (req: ListEmailMessagesRequest): Promise<ListEmailMessagesResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const { status, tag, cursor } = req.query as { status?: string; tag?: string; cursor?: string }
  if (status && !(emailStatus.enumValues as readonly string[]).includes(status)) {
    return new HttpResponse(HttpStatus.BAD_REQUEST, `Unknown status "${status}"`)
  }
  const where: SQL[] = []
  if (status) where.push(eq(emailMessages.status, status as EmailStatus))
  if (tag) where.push(eq(emailMessages.tag, tag))
  if (cursor) where.push(lt(emailMessages.id, cursor))
  const rows = await db
    .select()
    .from(emailMessages)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(emailMessages.id))
    .limit(PAGE + 1)

  const mask = emailConfig().isLive ? maskAddress : (a: string) => a
  return {
    messages: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      createdAt: r.createdAt.getTime(),
      to: [...r.toAddresses, ...r.ccAddresses].map(mask),
      subject: r.subject,
      tag: r.tag ?? undefined,
      status: r.status,
      statusDetail: r.statusDetail ?? undefined,
      hasPreview: r.bodyHtml !== null || r.bodyText !== null,
    })),
    nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : undefined,
  }
}
