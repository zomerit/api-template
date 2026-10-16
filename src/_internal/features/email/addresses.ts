import { EmailError } from './errors'

// api.md's linear-time pattern: a label can't contain a dot, so there is one way to match.
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const MAX_ADDRESS = 254

export function isEmailAddress(value: string): boolean {
  return value.length <= MAX_ADDRESS && EMAIL.test(value)
}

/** One address or a list → trimmed, lower-cased, de-duplicated; throws on a malformed one. */
export function normalizeAddresses(value: string | string[] | undefined, field: string): string[] {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value]
  const out: string[] = []
  for (const raw of list) {
    const address = String(raw).trim().toLowerCase()
    if (!isEmailAddress(address)) {
      throw new EmailError('invalid_address', `"${String(raw).slice(0, 80)}" in ${field} is not an email address.`)
    }
    if (!out.includes(address)) out.push(address)
  }
  return out
}

/** `Name <local@domain>`, with a non-ASCII or quote-bearing name encoded (RFC 2047) so any client reads it. */
export function formatMailbox(name: string, address: string): string {
  const clean = name.replace(/[\r\n]+/g, ' ').trim()
  if (!clean) return address
  if (/^[\x20-\x7e]*$/.test(clean) && !/["\\]/.test(clean)) return `"${clean}" <${address}>`
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?= <${address}>`
}

/** `j•••@example.com` — Live's recipients in the Studio (RFC 0132 §9). */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@')
  if (at <= 0) return '•••'
  return `${address[0]}•••${address.slice(at)}`
}
