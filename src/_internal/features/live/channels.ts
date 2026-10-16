import { logger } from '@/app'
import type { HttpRequest } from '@/generated'
import { LiveError } from './errors'

// RFC 0134 §5 — the channels pages may listen to, from `src/live.ts`, and who may. A channel name
// is at most four segments of `[A-Za-z0-9-]{1,50}` — AppSync's rule, enforced on every server so
// the Build Server behaves like Live. `me` is built in: the signed-in account's own channel.

export type ChannelRequest = Pick<HttpRequest, 'user'>
export type Channel = {
  pattern: string
  authorize: (req: ChannelRequest, params: Record<string, string>) => boolean | Promise<boolean>
}

const SEGMENT = /^[A-Za-z0-9-]{1,50}$/
const PATTERN_SEGMENT = /^(?::[a-zA-Z][a-zA-Z0-9]{0,30}|[A-Za-z0-9-]{1,50})$/

export function isChannelName(name: string): boolean {
  const parts = name.split('/')
  return parts.length >= 1 && parts.length <= 4 && parts.every((p) => SEGMENT.test(p))
}

export function assertChannelName(name: string): void {
  if (!isChannelName(name)) {
    throw new LiveError(
      `"${name.slice(0, 80)}" can't be a channel: use up to four parts of letters, digits and dashes, like board/42.`
    )
  }
}

export function defineChannel(pattern: string, authorize: Channel['authorize']): Channel {
  const parts = pattern.split('/')
  if (parts.length < 1 || parts.length > 4 || !parts.every((p) => PATTERN_SEGMENT.test(p))) {
    throw new LiveError(`"${pattern}" can't be a channel pattern: use up to four parts like board/:id.`)
  }
  return { pattern, authorize }
}

/** `board/:id` against `board/42` → `{ id: '42' }`; null when it doesn't match. Segment by segment, no regex on input. */
export function matchChannel(pattern: string, name: string): Record<string, string> | null {
  const want = pattern.split('/')
  const got = name.split('/')
  if (want.length !== got.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(':')) params[want[i].slice(1)] = got[i]
    else if (want[i] !== got[i]) return null
  }
  return params
}

let override: Channel[] | null = null
let loaded: Promise<Channel[]> | null = null

async function appChannels(): Promise<Channel[]> {
  if (override) return override
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module is the app's, and optional
    // @ts-ignore -- resolves in projects that have src/live.ts; the build stubs it elsewhere
    const mod = (await import('@/live')) as { channels?: unknown }
    return Array.isArray(mod.channels) ? (mod.channels as Channel[]) : []
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Cannot find module/.test(String(error)))
      return []
    throw error
  }
}

export function loadChannels(): Promise<Channel[]> {
  loaded ??= appChannels().catch((error) => {
    loaded = null
    throw error
  })
  return loaded
}

export function setChannelsForTests(channels: Channel[] | null): void {
  override = channels
  loaded = null
}

/** The account's own channel. */
export const accountChannel = (accountId: string) => `user/${accountId}`

/**
 * What `requested` resolves to for this caller, or null when they may not listen: `me` is always
 * theirs; anything else needs a rule in `src/live.ts` that says yes. A rule that throws says no.
 */
export async function authorizeChannel(req: ChannelRequest, requested: string): Promise<string | null> {
  if (requested === 'me') return accountChannel(req.user.acc)
  if (!isChannelName(requested)) return null
  if (requested === accountChannel(req.user.acc)) return requested
  for (const channel of await loadChannels()) {
    const params = matchChannel(channel.pattern, requested)
    if (!params) continue
    try {
      return (await channel.authorize(req, params)) ? requested : null
    } catch (error) {
      logger.warn(`[live] the rule for ${channel.pattern} failed: ${(error as Error).message}`)
      return null
    }
  }
  return null
}
