import { checkSecretName } from '../utils/check-secret-name'

/**
 * RFC 0114 §8 — the project's own secrets, from the one JSON SecureString `secrets` (name → value).
 * A parse failure names the problem, never the content, and yields `{}`; every name the platform
 * would not accept as a secret is dropped, so a hand-edited parameter cannot overwrite a platform
 * variable. Names the process already has are left alone (a warning names them), then the rest are
 * copied into `process.env` so code that reads `process.env.NAME` works too.
 */
export function loadProjectSecrets(
  raw: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): Readonly<Record<string, string>> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    console.error('[secrets] the secrets parameter is not valid JSON; none were loaded')
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error('[secrets] the secrets parameter is not a JSON object; none were loaded')
    return {}
  }
  const secrets: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' || !checkSecretName(name).ok) continue
    secrets[name] = value
    if (env[name] !== undefined) {
      console.warn(`[secrets] ${name} is already set in the environment; the environment's value is kept`)
      continue
    }
    env[name] = value
  }
  return Object.freeze(secrets)
}
