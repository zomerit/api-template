/**
 * OIDC `state` carries the post-login return origin across the Cognito redirect.
 *
 * The frontend that initiates login passes `back` (its own `origin`) to
 * `/auth/authorize-url`. Cognito only round-trips the opaque `state` param, so we
 * pack `back` into `state` here and recover it in the callback to decide which app
 * origin to send the user back to. Without this, every login lands on the single
 * `homePageUrl`, regardless of which app (e.g. web) started it.
 *
 * A PKCE login marks the state too, so the callback knows the browser holds the code verifier
 * and must redeem the code itself: `<nonce>.<back>.pkce` (either `back` or the mark may be absent).
 */

const PKCE_MARK = 'pkce'

/** Pack a CSRF nonce, the optional return origin, and the PKCE mark into the OIDC `state` value. */
export function encodeAuthState(back?: string, options?: { pkce?: boolean }): string {
  const nonce = crypto.randomUUID()
  // base64url is URL-safe and never contains '.', so it's a safe separator.
  const packedBack = back ? Buffer.from(back).toString('base64url') : ''
  if (options?.pkce) return `${nonce}.${packedBack}.${PKCE_MARK}`
  return packedBack ? `${nonce}.${packedBack}` : nonce
}

/** Recover what {@link encodeAuthState} packed into `state`. */
export function decodeAuthState(state: string): { back?: string; pkce: boolean } {
  const [, packedBack, mark] = state.split('.')
  const pkce = mark === PKCE_MARK
  if (!packedBack) return { pkce }
  try {
    return { back: Buffer.from(packedBack, 'base64url').toString('utf8'), pkce }
  } catch {
    return { pkce }
  }
}

/** A PKCE `code_challenge`: the base64url SHA-256 of the verifier (RFC 7636 §4.2). */
export function isValidCodeChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(challenge)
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
