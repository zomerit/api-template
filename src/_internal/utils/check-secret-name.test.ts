import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RESERVED_SECRET_NAMES, RESERVED_SECRET_PREFIXES } from '../constants'
import { checkSecretName } from './check-secret-name'

describe('checkSecretName', () => {
  it('accepts valid names', () => {
    for (const name of ['OPENWEATHER_API_KEY', 'AB', 'A1_B2', 'X'.repeat(63)]) {
      expect(checkSecretName(name)).toEqual({ ok: true })
    }
  })

  it('rejects lower case, a leading digit, a leading underscore, one character and 64 characters', () => {
    for (const name of ['openweather', 'Mixed_Case', '1ABC', '_ABC', 'A', 'X'.repeat(64), '', 'A-B']) {
      expect(checkSecretName(name)).toMatchObject({ ok: false, code: 'invalid' })
    }
  })

  it('rejects each reserved name', () => {
    for (const name of RESERVED_SECRET_NAMES) {
      const result = checkSecretName(name)
      // single-letter names would be `invalid`; none of the reserved names is one
      expect(result, name).toMatchObject({ ok: false, code: 'reserved' })
    }
  })

  it('rejects each reserved prefix (VITE_ is the public case)', () => {
    for (const prefix of RESERVED_SECRET_PREFIXES) {
      const result = checkSecretName(`${prefix}THING`)
      expect(result.ok).toBe(false)
      if (prefix === 'VITE_') expect(result).toMatchObject({ code: 'public' })
      else expect(result).toMatchObject({ code: 'reserved' })
    }
  })

  it('explains that VITE_ names are published', () => {
    const result = checkSecretName('VITE_KEY')
    expect(result.ok === false && result.message).toMatch(/published in the web app/)
  })

  it('reserves every key of EnvVars, so a new platform variable cannot be forgotten', () => {
    const source = readFileSync(join(__dirname, '../config/index.ts'), 'utf8')
    const block = /type EnvVars = \{([\s\S]*?)\} & NodeJS\.ProcessEnv/.exec(source)?.[1] ?? ''
    // eslint-disable-next-line sonarjs/super-linear-regex -- runs on our own source file, not input
    const keys = [...block.matchAll(/^\s*([A-Z][A-Z0-9_]*)\??:/gm)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(5)
    for (const key of keys) expect(checkSecretName(key).ok, key).toBe(false)
  })
})
