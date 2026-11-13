import { describe, expect, it } from 'vitest'
import { assertNullablesHaveType, findTypelessNullables } from './openapi-checks'

const ref = (name: string) => ({ allOf: [{ $ref: `#/components/schemas/${name}` }] })

describe('findTypelessNullables', () => {
  it('finds a nullable reference without a type', () => {
    const spec = {
      components: {
        schemas: {
          Person: { type: 'object', properties: { origin: { nullable: true, ...ref('PersonOrigin') } } },
        },
      },
    }
    expect(findTypelessNullables(spec)).toEqual(['components.schemas.Person.properties.origin'])
  })

  it('finds them in paths and arrays, and nullable: false too', () => {
    const spec = {
      paths: {
        '/x': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { oneOf: [{ type: 'string' }, { nullable: false }] } } },
            },
          },
        },
      },
    }
    expect(findTypelessNullables(spec)).toEqual(['paths./x.post.requestBody.content.application/json.schema.oneOf.1'])
  })

  it('accepts typed nullables and ignores examples and extensions', () => {
    const spec = {
      components: {
        schemas: {
          A: {
            type: 'object',
            properties: {
              name: { type: 'string', nullable: true },
              origin: { type: 'object', nullable: true, ...ref('PersonOrigin') },
            },
            example: { nullable: true },
            'x-note': { nullable: true },
          },
        },
      },
    }
    expect(findTypelessNullables(spec)).toEqual([])
  })
})

describe('assertNullablesHaveType', () => {
  it('names each offending schema', () => {
    const spec = { components: { schemas: { M: { nullable: true, ...ref('X') } } } }
    expect(() => assertNullablesHaveType(spec)).toThrow(/components\.schemas\.M\n/)
  })
})
