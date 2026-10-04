import { CheckAccessRequest, CheckAccessResponse } from '@/generated'
import { gate } from './lib/admin'
import { explainAccount } from './index'

/** POST /access/check — "can Sam approve invoice 42?", and the statement that decided it. */
export default async (req: CheckAccessRequest): Promise<CheckAccessResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const { accountId, action, resource } = req.body
  const { decision, by } = await explainAccount(accountId, action, resource)
  return {
    decision,
    ...(by && { by: { effect: by.effect, action: by.action, resource: by.resource, ...(by.via && { via: by.via }) } }),
  }
}
