import { db } from '@/app'
import { GetEmailMessageRequest, GetEmailMessageResponse, HttpResponse, HttpStatus } from '@/generated'
import { eq } from 'drizzle-orm'
import { maskAddress } from './addresses'
import { emailConfig } from './config'
import { emailMessages } from './schema'
import { studioOnly } from './studio'

/** GET /_email/messages/{id} — one message; its bodies only when it was captured or held (RFC 0132 §9). */
export default async (req: GetEmailMessageRequest): Promise<GetEmailMessageResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, req.params.id))
  if (!row) return new HttpResponse(HttpStatus.NOT_FOUND, 'No such message')
  const mask = emailConfig().isLive ? maskAddress : (a: string) => a
  return {
    id: row.id,
    createdAt: row.createdAt.getTime(),
    from: row.fromAddress,
    to: row.toAddresses.map(mask),
    cc: row.ccAddresses.map(mask),
    subject: row.subject,
    tag: row.tag ?? undefined,
    status: row.status,
    statusDetail: row.statusDetail ?? undefined,
    html: row.bodyHtml ?? undefined,
    text: row.bodyText ?? undefined,
  }
}
