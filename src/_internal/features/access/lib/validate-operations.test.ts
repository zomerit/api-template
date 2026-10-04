import { afterEach, describe, expect, it } from 'vitest'
import type { OpenAPI } from 'openapi-types'
import { parseAccess } from './load-catalog'
import { setDeclaration } from './state'
import { validateAccessOperations } from './validate-operations'

const spec = (access: unknown): OpenAPI.Document =>
  ({
    openapi: '3.0.0',
    info: { title: 't', version: '1' },
    paths: { '/reports/{id}': { patch: { operationId: 'report/patch', 'x-access': access } } },
  }) as unknown as OpenAPI.Document

describe('validateAccessOperations', () => {
  afterEach(() => setDeclaration(null))

  it('accepts a declared resource and action', () => {
    setDeclaration(parseAccess({ resources: { report: { actions: ['view', 'edit'] } } }))
    expect(() => validateAccessOperations(spec({ action: 'edit', resource: 'report/{id}' }))).not.toThrow()
  })
  it('names the operation when the type is undeclared', () => {
    setDeclaration(parseAccess({ resources: { report: { actions: ['view'] } } }))
    expect(() => validateAccessOperations(spec({ action: 'edit', resource: 'invoice/{id}' }))).toThrow(
      /PATCH \/reports\/\{id\} \(report\/patch\).*"invoice"/
    )
  })
  it('names the operation when the action is not on the resource', () => {
    setDeclaration(parseAccess({ resources: { report: { actions: ['view'] } } }))
    expect(() => validateAccessOperations(spec({ action: 'edit', resource: 'report/{id}' }))).toThrow(
      /action "edit" is not listed on resource "report"/
    )
  })
  it('errors when x-access is used with no access.json', () => {
    setDeclaration(null)
    expect(() => validateAccessOperations(spec({ action: 'edit', resource: 'report' }))).toThrow(/no src\/access\.json/)
  })
  it('ignores a spec without x-access, with or without a file', () => {
    const plain = {
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: { '/a': { get: { operationId: 'a' } } },
    } as unknown as OpenAPI.Document
    expect(() => validateAccessOperations(plain)).not.toThrow()
  })
})
