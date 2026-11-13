/**
 * Checks `generate-api.ts` runs on the merged spec before writing anything, so a spec the server
 * can't load fails at generation, next to its cause, instead of as a 500 on every request.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- an arbitrary parsed YAML tree
type SpecNode = any

/** Keys whose values are data, not schemas — an example object may hold any key. */
const DATA_KEYS = new Set(['example', 'examples', 'default', 'enum', 'const'])

/**
 * Where a schema sets `nullable` without `type`. The request validator's Ajv refuses to compile
 * such a schema, and it compiles every component at its first request — so one of them anywhere
 * in the spec answers every route, sign-in included, with HTTP 500
 * `"nullable" cannot be used without "type"`. The usual case is a nullable `$ref` written as
 * `{ nullable: true, allOf: [{ $ref }] }`, which needs the referenced schema's type beside it.
 */
export function findTypelessNullables(spec: SpecNode): string[] {
  const found: string[] = []
  const walk = (node: SpecNode, path: string[]) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, [...path, String(i)]))
      return
    }
    if ('nullable' in node && node.type === undefined) found.push(path.join('.'))
    for (const [key, value] of Object.entries<SpecNode>(node)) {
      if (DATA_KEYS.has(key) || key.startsWith('x-')) continue
      walk(value, [...path, key])
    }
  }
  walk(spec, [])
  return found
}

export function assertNullablesHaveType(spec: SpecNode) {
  const found = findTypelessNullables(spec)
  if (found.length === 0) return
  throw new Error(
    `"nullable" needs a "type" beside it, or the api answers every request with HTTP 500:\n` +
      found.map((p) => `  ${p}`).join('\n') +
      "\nFor a nullable reference, add the referenced schema's type (usually `type: object`):\n" +
      "  origin:\n    type: object\n    nullable: true\n    allOf:\n      - $ref: '#/components/schemas/PersonOrigin'"
  )
}
