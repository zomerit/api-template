import { accessAudit } from '../schema'
import type { Db } from './access-for'

// RFC 0124 §8.2 — who changed what. Every writer in the plugin calls `audit` inside its own
// transaction, so a change and its trail land together or not at all.

export type AuditActor = { type: 'account'; id: string } | { type: 'studio'; email: string }

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Writer = Db | Tx

/** The caller of a request: a Sapilon Studio principal, else the signed-in account. */
export function actorOf(req: { user?: { acc?: string } | null; studio?: { email: string } | null }): AuditActor {
  if (req.studio) return { type: 'studio', email: req.studio.email }
  return { type: 'account', id: req.user?.acc ?? 'unknown' }
}

/** The text stored in `invited_by` / shown in History: an account id, or `studio:<email>`. */
export const actorLabel = (actor: AuditActor) => (actor.type === 'studio' ? `studio:${actor.email}` : actor.id)

export async function audit(
  client: Writer,
  actor: AuditActor,
  action: string,
  subject: string,
  detail?: Record<string, unknown>
): Promise<void> {
  await client.insert(accessAudit).values({
    actorType: actor.type,
    actor: actor.type === 'studio' ? actor.email : actor.id,
    action,
    subject,
    detail: detail ?? null,
  })
}
