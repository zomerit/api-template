/**
 * Matches a content type against the service's allowlist expression — a comma-separated list
 * where `*` is a wildcard, `image/*` matches a whole family, and a `!`-prefixed entry denies.
 * Denies win, so the default (`*` plus a handful of `!executable` entries) is permissive with
 * a blocklist (RFC 0073 §6).
 *
 * The web helper (`uploadFile`) mirrors this so the browser can reject early; this copy is
 * the one that counts.
 */
export function isContentTypeAllowed(contentType: string, expression: string): boolean {
  const type = normalizeContentType(contentType)
  const entries = expression
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)

  const denied = entries.filter((entry) => entry.startsWith('!')).map((entry) => entry.slice(1))
  if (denied.some((pattern) => matches(type, pattern))) return false

  const allowed = entries.filter((entry) => !entry.startsWith('!'))
  return allowed.some((pattern) => matches(type, pattern))
}

/** Drops any `; charset=…` parameters and lower-cases, so `TEXT/CSV; charset=utf-8` matches. */
export function normalizeContentType(contentType: string): string {
  return (contentType || '').toLowerCase().split(';')[0].trim()
}

function matches(contentType: string, pattern: string): boolean {
  if (pattern === '*' || pattern === '*/*') return true
  if (pattern.endsWith('/*')) return contentType.startsWith(pattern.slice(0, -1))
  return contentType === pattern
}
