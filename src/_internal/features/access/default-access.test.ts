import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseAccess } from './lib/load-catalog'

// The api template ships this file as `src/access.json` (level 1: Admin and User, nothing else).
describe('access.default.json', () => {
  const text = readFileSync(join(__dirname, 'access.default.json'), 'utf8')

  it('is a valid access declaration', () => {
    const declaration = parseAccess(JSON.parse(text))
    expect(Object.keys(declaration.roles).sort()).toEqual(['admin', 'user'])
    expect(declaration.defaultRole).toBe('user')
    expect(declaration.resources.access.actions).toEqual(['view', 'edit'])
  })

  it('points $schema at the schema the template ships beside it', () => {
    expect(JSON.parse(text).$schema).toBe('./_internal/features/access/access.schema.json')
    expect(JSON.parse(readFileSync(join(__dirname, 'access.schema.json'), 'utf8')).title).toMatch(/access/i)
  })
})
