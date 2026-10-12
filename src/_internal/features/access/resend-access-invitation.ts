import { db, logger } from '@/app'
import { HttpResponse, HttpStatus, ResendAccessInvitationRequest, ResendAccessInvitationResponse } from '@/generated'
import { and, eq, isNull } from 'drizzle-orm'
import { gate, notFound } from './lib/admin'
import { actorOf, audit } from './lib/audit'
import { findPerson } from './lib/people'
import { userPool } from './lib/user-pool'
import { accessInvitations } from './schema'

/** POST /access/invitations/{id}/resend — sends the email again and starts the seven days again. */
export default async (req: ResendAccessInvitationRequest): Promise<ResendAccessInvitationResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const [invitation] = await db
    .select()
    .from(accessInvitations)
    .where(
      and(
        eq(accessInvitations.id, req.params.id),
        isNull(accessInvitations.acceptedAt),
        isNull(accessInvitations.revokedAt)
      )
    )
  if (!invitation) return notFound('invitation')

  try {
    await userPool.invite({ email: invitation.email, name: invitation.name, resend: true })
  } catch (error) {
    logger.warn(`access: invitation resend failed: ${(error as Error)?.message}`)
    return new HttpResponse(HttpStatus.BAD_GATEWAY, 'Could not send the invitation email.')
  }
  await db.transaction(async (tx) => {
    await tx.update(accessInvitations).set({ invitedAt: new Date() }).where(eq(accessInvitations.id, invitation.id))
    await audit(tx, actorOf(req), 'resend', invitation.id)
  })
  return (await findPerson(invitation.id))!
}
