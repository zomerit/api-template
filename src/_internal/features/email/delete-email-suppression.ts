import { db } from '@/app'
import { DeleteEmailSuppressionRequest, DeleteEmailSuppressionResponse, HttpResponse, HttpStatus } from '@/generated'
import { eq } from 'drizzle-orm'
import { emailSuppressions } from './schema'
import { studioOnly } from './studio'

const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * DELETE /_email/suppressions/{address} — mail an address again (its owner fixed their mailbox).
 * Takes the address, or the id of the message that suppressed it: on Live the Studio only ever
 * sees addresses in part, so it names the message instead.
 */
export default async (req: DeleteEmailSuppressionRequest): Promise<DeleteEmailSuppressionResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const key = String(req.params.address)
  await db
    .delete(emailSuppressions)
    .where(
      MESSAGE_ID.test(key) ? eq(emailSuppressions.messageId, key) : eq(emailSuppressions.address, key.toLowerCase())
    )
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
