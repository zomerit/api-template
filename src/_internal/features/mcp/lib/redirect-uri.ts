// RFC 0153 §10.3 — which redirect URIs a client may register, and when a presented one matches.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
/** A private app scheme in reverse-domain form (RFC 8252 §7.1): `com.example.app`, `cursor`. */
const APP_SCHEME = /^[a-z][a-z0-9+.-]{1,63}:$/

function parse(uri: string): URL | null {
  if (typeof uri !== 'string' || uri.length > 2000) return null
  try {
    return new URL(uri)
  } catch {
    return null
  }
}

export function isLoopbackHttp(uri: string): boolean {
  const url = parse(uri)
  return !!url && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

/** Shown on the consent page as "an app on this computer": loopback, or an app's own scheme. */
export function isLocalRedirect(uri: string): boolean {
  const url = parse(uri)
  return !!url && (isLoopbackHttp(uri) || (url.protocol !== 'https:' && url.protocol !== 'http:'))
}

export function isAllowedRedirectUri(uri: string, applicationType: 'web' | 'native'): boolean {
  const url = parse(uri)
  if (!url || url.hash) return false
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return true
  if (isLoopbackHttp(uri)) return true
  // App schemes only for native clients; never script-capable or web-ish schemes.
  if (applicationType !== 'native' || !APP_SCHEME.test(url.protocol)) return false
  return !['javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:', 'http:'].includes(url.protocol)
}

/**
 * Exact string match (RFC 9700 §4.1.3), except loopback `http`, where any port matches the
 * registered one (RFC 8252 §7.3): native apps pick a free port at run time.
 */
export function redirectUriMatches(registered: readonly string[], presented: string): boolean {
  if (registered.includes(presented)) return true
  if (!isLoopbackHttp(presented)) return false
  const p = parse(presented)!
  return registered.some((candidate) => {
    if (!isLoopbackHttp(candidate)) return false
    const r = parse(candidate)!
    return r.hostname === p.hostname && r.pathname === p.pathname && r.search === p.search
  })
}

/** What the consent page shows about where the person is sent back. */
export function describeRedirect(uri: string): { host: string; local: boolean } {
  const url = parse(uri)
  if (!url) return { host: '', local: false }
  if (isLocalRedirect(uri))
    return { host: url.protocol === 'http:' ? url.hostname : url.protocol.slice(0, -1), local: true }
  return { host: url.host, local: false }
}
