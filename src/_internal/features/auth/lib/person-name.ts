import type { Claim } from '../types'

/**
 * A person's name between the identity provider, which may know one full name, and the app, which keeps
 * a first and a last (RFC 0156).
 */
export type PersonName = { firstName?: string; lastName?: string }

/** The api's limit for a first or last name. A session carries both, and its exchange token travels in a URL. */
const MAX_LENGTH = 100

/**
 * A provider can put anything under a claim; only text is a name, and only with a letter or a digit in it.
 * Someone without a last name types "-" where a sign-up page insists on one, and our pools hold `NO_NAME`.
 */
function clean(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim().slice(0, MAX_LENGTH).trim()
  return /[\p{L}\p{N}]/u.test(text) ? text : undefined
}

/**
 * "Jan van der Berg" → Jan / van der Berg. The first space is the best single guess: a prefix ("van der",
 * "de", "bin") goes with the last name, and more people have one than have two first names. Someone it
 * gets wrong corrects it once, in their profile.
 */
export function splitFullName(name: unknown): PersonName {
  if (typeof name !== 'string') return {}
  const [first, ...rest] = name.trim().split(/\s+/)
  return { firstName: clean(first), lastName: clean(rest.join(' ')) }
}

/** The one full name our Cognito pools require; '' when neither part is known. */
export function fullName({ firstName, lastName }: { firstName?: string | null; lastName?: string | null }): string {
  return [firstName?.trim(), lastName?.trim()].filter(Boolean).join(' ')
}

/** What a pool that requires a name gets when nobody gave one. `namesFromClaim` doesn't take it for a name. */
export function placeholderName(email: string): string {
  return email.split('@')[0]
}

/** What a pool that requires a first and a last name gets for one nobody gave. Cognito refuses an empty one. */
export const NO_NAME = ' '

/**
 * Whether `name` only stands in for one: an email address (our pools map Apple's `name` to it) or the
 * part before the @ (`placeholderName`). "Sara" from sara@acme.com is a name; "sara" could be either, and
 * no name, which the person can fill in, is better than a wrong one.
 */
function standsIn(name: string, email: string): boolean {
  const placeholder = placeholderName(email)
  return name.includes('@') || name === placeholder || name === placeholder.toLowerCase()
}

/** The first and last name an id token gives, as far as it gives them. */
export function namesFromClaim(claim: Claim): PersonName {
  const firstName = clean(claim.first_name) ?? clean(claim.given_name)
  const lastName = clean(claim.last_name) ?? clean(claim.family_name)
  if (firstName || lastName) return { firstName, lastName }

  const name = typeof claim.name === 'string' ? claim.name.trim() : ''
  return name && !standsIn(name, claim.email) ? splitFullName(name) : {}
}
