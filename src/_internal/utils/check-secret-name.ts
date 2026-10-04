import { RESERVED_SECRET_NAMES, RESERVED_SECRET_PREFIXES, SECRET_NAME_PATTERN } from '../constants'

export type SecretNameCheck = { ok: true } | { ok: false; code: 'invalid' | 'reserved' | 'public'; message: string }

/** RFC 0114 §5.2 — whether `name` can be a project secret (and so an environment variable). */
export function checkSecretName(name: string): SecretNameCheck {
  if (name.startsWith('VITE_')) {
    return {
      ok: false,
      code: 'public',
      message: 'Names starting with VITE_ are published in the web app for everyone to read. Secrets never are.',
    }
  }
  if (!SECRET_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      code: 'invalid',
      message: 'Use capital letters, digits and underscores, starting with a letter (2–63 characters).',
    }
  }
  if ((RESERVED_SECRET_NAMES as readonly string[]).includes(name)) {
    return { ok: false, code: 'reserved', message: `${name} is used by the platform. Choose another name.` }
  }
  const prefix = RESERVED_SECRET_PREFIXES.find((p) => name.startsWith(p))
  if (prefix) {
    return { ok: false, code: 'reserved', message: `Names starting with ${prefix} are used by the platform.` }
  }
  return { ok: true }
}
