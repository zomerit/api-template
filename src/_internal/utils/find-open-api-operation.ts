import { OpenAPI } from 'openapi-types'

export function findOpenApiOperation(openapi: OpenAPI.Document, method: string, reqPath: string) {
  // Concrete paths win over templated ones (e.g. /account/expertise over /account/{accountId}),
  // and a path item without the method must not shadow a later match.
  let templatedMatch = null
  for (const [pathPattern, pathItem] of Object.entries(openapi.paths as Record<string, any>)) {
    const operation = pathItem[method]
    if (!operation) continue
    if (pathPattern === reqPath) return operation
    const regex = new RegExp('^' + pathPattern.replace(/{[^}]+}/g, '[^/]+') + '$')
    if (templatedMatch === null && regex.test(reqPath)) {
      templatedMatch = operation
    }
  }
  return templatedMatch
}
