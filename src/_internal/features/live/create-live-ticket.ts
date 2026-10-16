import { CreateLiveTicketRequest, CreateLiveTicketResponse, HttpResponse, HttpStatus } from '@/generated'
import { requireService } from '../services'
import { authorizeChannel } from './channels'
import { liveConfig } from './config'
import { LIVE_SOCKET_PATH } from './local-server'
import { signTicket } from './ticket'

/**
 * POST /_live/tickets — which of these channels the caller may hear, and a ticket that opens them
 * (RFC 0134 §6). A channel no rule allows, or whose rule says no, comes back in `denied`.
 */
export default async (req: CreateLiveTicketRequest): Promise<CreateLiveTicketResponse> => {
  requireService('live', 'live tickets')
  const requested = [...new Set(req.body.channels)]
  if (requested.length === 0 || requested.length > 20)
    return new HttpResponse(HttpStatus.BAD_REQUEST, 'Ask for 1 to 20 channels')
  const allowed: Record<string, string> = {}
  const denied: string[] = []
  for (const name of requested) {
    const resolved = await authorizeChannel(req, name)
    if (resolved) allowed[name] = resolved
    else denied.push(name)
  }
  const cfg = liveConfig()
  const { ticket, expiresAt } = signTicket(cfg.privateKey, req.user.acc, [...new Set(Object.values(allowed))])
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
  const url =
    cfg.transport === 'appsync' && cfg.realtimeUrl
      ? `${cfg.realtimeUrl}/event/realtime`
      : `${forwarded === 'https' ? 'wss' : 'ws'}://${host}${LIVE_SOCKET_PATH}`
  return { ticket, expiresAt, url, allowed, denied }
}
