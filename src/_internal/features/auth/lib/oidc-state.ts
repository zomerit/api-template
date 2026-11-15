/**
 * OIDC `state` carries the post-login return origin across the Cognito redirect.
 *
 * The frontend that initiates login passes `back` (its own `origin`) to
 * `/auth/authorize-url`. Cognito only round-trips the opaque `state` param, so we
 * pack `back` into `state` here and recover it in the callback to decide which app
 * origin to send the user back to. Without this, every login lands on the single
 * `homePageUrl`, regardless of which app (e.g. web) started it.
 *
 * A third part marks how the login began: `pkce` when the browser holds the code verifier and must
 * redeem the code itself; `relogin` when logout started it, so the callback sends the browser back to
 * the app to sign in the usual way. `<nonce>.<back>.<mark>` (either `back` or the mark may be absent).
 */

const PKCE_MARK = 'pkce'
const RELOGIN_MARK = 'relogin'

/** Pack a CSRF nonce, the optional return origin, and how the login began into the OIDC `state` value. */
export function encodeAuthState(back?: string, options?: { pkce?: boolean; relogin?: boolean }): string {
  const nonce = crypto.randomUUID()
  // base64url is URL-safe and never contains '.', so it's a safe separator.
  const packedBack = back ? Buffer.from(back).toString('base64url') : ''
  if (options?.pkce) return `${nonce}.${packedBack}.${PKCE_MARK}`
  if (options?.relogin) return `${nonce}.${packedBack}.${RELOGIN_MARK}`
  return packedBack ? `${nonce}.${packedBack}` : nonce
}

/** Recover what {@link encodeAuthState} packed into `state`. */
export function decodeAuthState(state: string): { back?: string; pkce: boolean; relogin: boolean } {
  const [, packedBack, mark] = state.split('.')
  const pkce = mark === PKCE_MARK
  const relogin = mark === RELOGIN_MARK
  if (!packedBack) return { pkce, relogin }
  try {
    return { back: Buffer.from(packedBack, 'base64url').toString('utf8'), pkce, relogin }
  } catch {
    return { pkce, relogin }
  }
}

/** A PKCE `code_challenge`: the base64url SHA-256 of the verifier (RFC 7636 §4.2). */
export function isValidCodeChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(challenge)
}

/**
 * Resolve where to send the browser after login, guarding against open redirects.
 *
 * `back` is trusted only when its origin matches the home page origin or is listed in the CORS
 * allow-list; otherwise this falls back to `homePageUrl`. A localhost origin is trusted only with
 * `allowLocalhost` — a laptop's api (RFC 0149 §7): on a server, anyone running something on their
 * own localhost could be handed a signed-in return.
 *
 * RFC 0117 §7 — on one web address each app lives on a path, so `back` may carry it
 * (`https://web.x.com/studio/`). The origin is checked exactly as before; the path is kept only when it
 * is a single safe segment (`/studio/`) or `/`. Anything else returns the origin alone, so a crafted
 * `back` can never choose where on a trusted origin the browser lands. A `back` with no path behaves
 * as it always did and returns the bare origin.
 */
export type LoginReturnOptions = { allowLocalhost?: boolean }

/**
 * Whether an api running as `env` may hand a sign-in back to localhost: a developer's machine, a Build
 * Server (`dev`, or `development` from its supervisor) or a test run, whose apps sit on other localhost
 * ports than the home page. Every deployed api — Live, Rehearsal, any other name — may not.
 */
export function trustsLocalhostReturns(env: string): boolean {
  return env === 'dev' || env === 'development' || env === 'test'
}

export function resolveLoginReturn(
  back: string | undefined,
  homePageUrl: string,
  corsAllowedOrigins?: string,
  options?: LoginReturnOptions
): string {
  if (!back) return homePageUrl
  let origin: string
  let hostname: string
  let pathname: string
  try {
    const url = new URL(back)
    origin = url.origin
    hostname = url.hostname
    pathname = url.pathname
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
  if (!allowed.has(origin) && !(isLocalhost && options?.allowLocalhost)) return homePageUrl
  return SAFE_MOUNT.test(pathname) ? `${origin}${pathname}` : origin
}

/** A single lowercase segment between slashes — an app's mount (`/studio/`). */
const SAFE_MOUNT = /^\/[a-z0-9-]+\/$/

/** The same, reduced to the origin: what {@link resolveLoginReturn} returned before RFC 0117. */
export function resolveLoginOrigin(
  back: string | undefined,
  homePageUrl: string,
  corsAllowedOrigins?: string,
  options?: LoginReturnOptions
): string {
  const resolved = resolveLoginReturn(back, homePageUrl, corsAllowedOrigins, options)
  try {
    return new URL(resolved).origin
  } catch {
    return resolved
  }
}
