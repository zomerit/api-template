import { config } from '@/config'
import { IntegrationError } from './errors'

export type IntegrationRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** The provider's own path, relative to its API root (`/chat.postMessage`) — see the integration's guide. */
  path: string
  query?: Record<string, string | number | boolean | (string | number | boolean)[]>
  /** Only `Content-Type`, `Accept`, `Idempotency-Key` and a few the integration lists are passed on. */
  headers?: Record<string, string>
  /** An object is sent as JSON; a string is sent as it is (form-encoded APIs such as Stripe's). */
  body?: unknown
}

/** The provider's answer, unchanged: its status (a 404 or 429 here is the provider's), safe headers and body. */
export type IntegrationResponse<T = unknown> = { status: number; headers: Record<string, string>; body: T }

const PROVIDER_HEADERS = [
  'content-type',
  'content-disposition',
  'retry-after',
  'etag',
  'last-modified',
  'location',
  'link',
]

let fetchImpl: typeof fetch = (...args) => fetch(...args)
/** Test seam: the one place the client talks to the network. */
export function setFetchForTests(impl: typeof fetch | undefined) {
  fetchImpl = impl ?? ((...args) => fetch(...args))
  connectedCache = undefined
}

function gateway() {
  if (!config.sapilon.isConfigured) {
    throw new IntegrationError(
      'integrations_unavailable',
      'This environment has no Sapilon key yet, so integrations are not reachable here. Publish the app, or start the Build Server, after connecting the integration.'
    )
  }
  return {
    base: `${config.sapilon.apiUrl}/api/integrations/v1`,
    auth: { Authorization: `Bearer ${config.sapilon.key}` },
  }
}

async function gatewayError(res: Response): Promise<IntegrationError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
  const retryAfter = Number(res.headers.get('retry-after'))
  return new IntegrationError(
    body?.error?.code ?? 'gateway_error',
    body?.error?.message ?? 'The integrations gateway refused the request.',
    res.status,
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
  )
}

/**
 * Calls an external system through Sapilon, as the account connected on the Integrations page.
 * Throws `IntegrationError` for a gateway failure; a provider error (`status >= 400` without the
 * gateway's marker) is returned for the caller to read, because that is the provider's answer.
 */
export async function request<T = unknown>(key: string, req: IntegrationRequest): Promise<IntegrationResponse<T>> {
  const { base, auth } = gateway()
  const res = await fetchImpl(`${base}/${encodeURIComponent(key)}/request`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  if (res.headers.get('x-sapilon-error')) throw await gatewayError(res)

  const headers: Record<string, string> = {}
  for (const name of PROVIDER_HEADERS) {
    const value = res.headers.get(name)
    if (value !== null) headers[name] = value
  }
  const type = headers['content-type'] ?? ''
  let body: unknown
  if (type.includes('json')) body = await res.json().catch(() => null)
  else if (type.startsWith('text/') || type === '') body = await res.text()
  else body = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers, body: body as T }
}

const CONNECTED_TTL_MS = 60_000
let connectedCache: { at: number; keys: Set<string> } | undefined

/**
 * Whether `key` is connected for this environment — cached for a minute. Use it to degrade
 * gracefully: when false, tell the user to connect it on the Integrations page instead of failing.
 */
export async function isConnected(key: string): Promise<boolean> {
  if (!config.sapilon.isConfigured) return false
  if (!connectedCache || Date.now() - connectedCache.at > CONNECTED_TTL_MS) {
    try {
      const { base, auth } = gateway()
      const res = await fetchImpl(base, { headers: auth })
      if (!res.ok) return false
      const body = (await res.json()) as { connected?: { key: string }[] }
      connectedCache = { at: Date.now(), keys: new Set((body.connected ?? []).map((c) => c.key)) }
    } catch {
      return false
    }
  }
  return connectedCache.keys.has(key)
}
