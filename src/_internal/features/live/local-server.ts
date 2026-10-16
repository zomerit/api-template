import { logger } from '@/app'
import type { Server, IncomingMessage } from 'http'
import type { Duplex } from 'stream'
import { WebSocket, WebSocketServer } from 'ws'
import { liveConfig } from './config'
import { verifyTicket } from './ticket'

// RFC 0134 §6 — the Build Server's and a local checkout's stand-in for the Event API: the subset of
// AppSync Events' WebSocket protocol the web client uses, so the page never knows which it talks to.
// One process, so subscriptions are an in-memory map.

export const LIVE_SOCKET_PATH = '/api/_live/socket'
const NAMESPACE = '/live/'
const KEEP_ALIVE_MS = 60_000

type Subscription = { socket: WebSocket; id: string }
const byChannel = new Map<string, Set<Subscription>>()

function headerTicket(req: IncomingMessage): string | undefined {
  const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((p) => p.trim())
  const header = protocols.find((p) => p.startsWith('header-'))
  if (!header) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(header.slice('header-'.length), 'base64url').toString('utf8')) as {
      Authorization?: unknown
    }
    return typeof parsed.Authorization === 'string' ? parsed.Authorization : undefined
  } catch {
    return undefined
  }
}

const send = (socket: WebSocket, message: unknown) =>
  socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message))

/** Delivers one event to everyone on the channel (the local transport's publish). */
export function deliverLocally(channel: string, event: unknown): number {
  const subs = byChannel.get(channel)
  if (!subs) return 0
  const payload = JSON.stringify(event)
  for (const sub of subs) send(sub.socket, { type: 'data', id: sub.id, event: payload })
  return subs.size
}

export function attachLiveSocket(server: Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has('aws-appsync-event-ws') ? 'aws-appsync-event-ws' : false),
  })

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url || req.url.split('?')[0] !== LIVE_SOCKET_PATH) return
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
    const connectionTicket = headerTicket(req)
    const mine = new Map<string, string>() // subscription id → channel
    const keepAlive = setInterval(() => send(socket, { type: 'ka' }), KEEP_ALIVE_MS)
    keepAlive.unref?.()

    const drop = (id: string) => {
      const channel = mine.get(id)
      if (!channel) return
      mine.delete(id)
      const subs = byChannel.get(channel)
      if (!subs) return
      for (const sub of subs) if (sub.socket === socket && sub.id === id) subs.delete(sub)
      if (subs.size === 0) byChannel.delete(channel)
    }

    socket.on('message', (raw) => {
      let message: { type?: string; id?: string; channel?: string; authorization?: { Authorization?: string } }
      try {
        message = JSON.parse(String(raw))
      } catch {
        return
      }
      if (message.type === 'connection_init')
        return void send(socket, { type: 'connection_ack', connectionTimeoutMs: 300_000 })
      if (message.type === 'unsubscribe' && message.id) {
        drop(message.id)
        return void send(socket, { type: 'unsubscribe_success', id: message.id })
      }
      if (message.type !== 'subscribe' || !message.id || typeof message.channel !== 'string') return
      const ticket = message.authorization?.Authorization ?? connectionTicket
      const claims = ticket ? verifyTicket(liveConfig().publicKey, ticket) : null
      const channel = message.channel.startsWith(NAMESPACE) ? message.channel.slice(NAMESPACE.length) : null
      if (!claims || !channel || !claims.ch.includes(channel)) {
        return void send(socket, {
          type: 'subscribe_error',
          id: message.id,
          errors: [{ errorType: 'UnauthorizedException', message: 'This ticket does not open that channel.' }],
        })
      }
      drop(message.id)
      mine.set(message.id, channel)
      const subs = byChannel.get(channel) ?? new Set<Subscription>()
      subs.add({ socket, id: message.id })
      byChannel.set(channel, subs)
      send(socket, { type: 'subscribe_success', id: message.id })
    })

    socket.on('close', () => {
      clearInterval(keepAlive)
      for (const id of [...mine.keys()]) drop(id)
    })
  })
  logger.info(`[live] local live updates at ${LIVE_SOCKET_PATH}`)
}
