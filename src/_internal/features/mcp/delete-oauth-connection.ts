import { DeleteOauthConnectionRequest, DeleteOauthConnectionResponse, HttpResponse, HttpStatus } from '@/generated'
import { requireService } from '@internal/features/services'
import { endConnection } from './lib/tokens'

/** RFC 0153 §10.6 — Disconnect or Revoke: ends one of the caller's own connections at once. */
export default async (req: DeleteOauthConnectionRequest): Promise<DeleteOauthConnectionResponse> => {
  requireService('mcp', 'Connected apps')
  const ended = await endConnection(req.user.acc, req.params.id)
  if (!ended) return new HttpResponse(HttpStatus.NOT_FOUND, 'No such connection.')
  return new HttpResponse(HttpStatus.NO_CONTENT, { body: '' })
}
