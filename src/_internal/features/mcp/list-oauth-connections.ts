import { ListOauthConnectionsRequest, ListOauthConnectionsResponse } from '@/generated'
import { requireService } from '@internal/features/services'
import { listConnections } from './lib/connections'

/** RFC 0153 §8.2 — the caller's connected apps and personal tokens. */
export default async (req: ListOauthConnectionsRequest): Promise<ListOauthConnectionsResponse> => {
  requireService('mcp', 'Connected apps')
  return listConnections(req.user.acc)
}
