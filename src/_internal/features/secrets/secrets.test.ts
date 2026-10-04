import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/config', () => ({ config: { env: 'prod', secrets: {} as Record<string, string> } }))

import { config } from '@/config'
import { loadProjectSecrets } from '../../config/project-secrets'
import { SecretMissingError, secrets, setSecretsForTests } from './index'

const setEnv = (env: string) => ((config as { env: string }).env = env)

describe('loadProjectSecrets', () => {
  it('parses the JSON and copies new names into the environment', () => {
    const env: NodeJS.ProcessEnv = {}
    const loaded = loadProjectSecrets(JSON.stringify({ OPENWEATHER_API_KEY: 'abc' }), env)
    expect(loaded).toEqual({ OPENWEATHER_API_KEY: 'abc' })
    expect(env.OPENWEATHER_API_KEY).toBe('abc')
  })

  it('does not overwrite a name the environment already has, and says which', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const env: NodeJS.ProcessEnv = { WEATHER_KEY: 'from-env' }
    loadProjectSecrets(JSON.stringify({ WEATHER_KEY: 'from-ssm' }), env)
    expect(env.WEATHER_KEY).toBe('from-env')
    expect(warn.mock.calls[0][0]).toContain('WEATHER_KEY')
    expect(warn.mock.calls[0][0]).not.toContain('from-ssm')
    warn.mockRestore()
  })

  it('ignores a reserved name in the JSON', () => {
    const env: NodeJS.ProcessEnv = { DATABASE_URL: 'postgres://real' }
    const loaded = loadProjectSecrets(JSON.stringify({ DATABASE_URL: 'evil', AWS_REGION: 'x', VITE_X: 'y' }), env)
    expect(loaded).toEqual({})
    expect(env.DATABASE_URL).toBe('postgres://real')
    expect(env.AWS_REGION).toBeUndefined()
  })

  it('yields {} for bad JSON without printing the content', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(loadProjectSecrets('not json sk_fixture_9f3b7c1d', {})).toEqual({})
    expect(loadProjectSecrets('[1,2]', {})).toEqual({})
    expect(loadProjectSecrets(undefined, {})).toEqual({})
    expect(JSON.stringify(error.mock.calls)).not.toContain('sk_fixture')
    error.mockRestore()
  })
})

describe('secrets', () => {
  beforeEach(() => {
    ;(config as { secrets: Record<string, string> }).secrets = { FROM_SSM: 'one' }
    setEnv('prod')
  })
  afterEach(() => {
    setSecretsForTests(undefined)
    delete process.env.FROM_ENV
  })

  it('reads SSM-sourced values, then the environment', () => {
    process.env.FROM_ENV = 'two'
    expect(secrets.get('FROM_SSM')).toBe('one')
    expect(secrets.get('FROM_ENV')).toBe('two')
    expect(secrets.has('FROM_SSM')).toBe(true)
    expect(secrets.has('NOPE')).toBe(false)
  })

  it.each([
    ['prod', 'Live'],
    ['stage', 'Rehearsal'],
    ['dev', 'the Build Server'],
    ['test', 'this checkout'],
  ])('names %s as %s in the missing-secret message', (env, name) => {
    setEnv(env)
    expect(() => secrets.get('MISSING_KEY')).toThrow(SecretMissingError)
    expect(() => secrets.get('MISSING_KEY')).toThrow(`MISSING_KEY isn't set for ${name}`)
    expect(() => secrets.get('MISSING_KEY')).toThrow(/Secrets page/)
  })

  it('setSecretsForTests replaces what get and has see', () => {
    setSecretsForTests({ ONLY_HERE: 'x' })
    expect(secrets.get('ONLY_HERE')).toBe('x')
    expect(secrets.has('FROM_SSM')).toBe(false)
    setSecretsForTests(undefined)
    expect(secrets.get('FROM_SSM')).toBe('one')
  })
})
