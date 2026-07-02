/**
 * OIDC `state` carries the post-login return origin across the Cognito redirect.
 *
 * The frontend that initiates login passes `back` (its own `origin`) to
 * `/auth/authorize-url`. Cognito only round-trips the opaque `state` param, so we
 * pack `back` into `state` here and recover it in the callback to decide which app
 * origin to send the user back to. Without this, every login lands on the single
 * `homePageUrl`, regardless of which app (e.g. web-project, web-backoffice) started it.
 */

/** Pack a CSRF nonce and the optional return origin into the OIDC `state` value. */
export function encodeAuthState(back?: string): string {
  const nonce = crypto.randomUUID()
  if (!back) return nonce
  // base64url is URL-safe and never contains '.', so it's a safe separator.
  return `${nonce}.${Buffer.from(back).toString('base64url')}`
}

/** Recover the return origin packed into `state` by {@link encodeAuthState}. */
export function decodeAuthState(state: string): { back?: string } {
  const idx = state.indexOf('.')
  if (idx === -1) return {}
  try {
    const back = Buffer.from(state.slice(idx + 1), 'base64url').toString('utf8')
    return { back }
  } catch {
    return {}
  }
}

/**
 * Resolve the origin to redirect to after login, guarding against open redirects.
 *
 * Returns `back`'s origin only when it is trusted — it matches the home page origin,
 * is listed in the CORS allow-list, or is a localhost dev origin. Otherwise falls
 * back to `homePageUrl`.
 */
export function resolveLoginOrigin(back: string | undefined, homePageUrl: string, corsAllowedOrigins?: string): string {
  if (!back) return homePageUrl
  let origin: string
  let hostname: string
  try {
    const url = new URL(back)
    origin = url.origin
    hostname = url.hostname
  } catch {
    return homePageUrl
  }

  const allowed = new Set<string>()
  try {
    allowed.add(new URL(homePageUrl).origin)
  } catch {}
  for (const o of (corsAllowedOrigins ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    allowed.add(o)
  }

  const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1'
  return allowed.has(origin) || isLocalhost ? origin : homePageUrl
}
