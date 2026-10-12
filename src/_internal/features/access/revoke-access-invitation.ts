import { db, logger } from '@/app'
import { HttpResponse, HttpStatus, RevokeAccessInvitationRequest, RevokeAccessInvitationResponse } from '@/generated'
import { and, eq, isNull } from 'drizzle-orm'
import { gate, notFound } from './lib/admin'
import { actorOf, audit } from './lib/audit'
import { userPool } from './lib/user-pool'
import { accessInvitations } from './schema'

/** DELETE /access/invitations/{id} — the address can be invited again. */
export default async (req: RevokeAccessInvitationRequest): Promise<RevokeAccessInvitationResponse> => {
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

  await db.transaction(async (tx) => {
    await tx.update(accessInvitations).set({ revokedAt: new Date() }).where(eq(accessInvitations.id, invitation.id))
    await audit(tx, actorOf(req), 'revoke', invitation.id)
  })
  try {
    await userPool.remove(invitation.email)
  } catch (error) {
    // The invitation is revoked either way; a stray pool user never reaches the app without an account row.
    logger.warn(`access: could not remove the pool user of a revoked invitation: ${(error as Error)?.message}`)
  }
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
