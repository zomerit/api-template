import { logger } from '@/app'
import { config } from '@/config'
import express, { NextFunction, Request, Response } from 'express'
import type { McpDefinition } from './declare'
import { settingsOf } from './declare'
import { loadMcp } from './load-mcp'
import { findCaller, type McpCaller } from './lib/caller'
import { authorizationServerMetadata, bearerChallenge, protectedResourceMetadata } from './lib/metadata'
import { hit } from './lib/rate-counts'
import { allScopes, expandScopes } from './lib/scopes'
import { serveMcp } from './lib/serve'

// RFC 0153 §9 and §10.2 — the platform's root routes: `/mcp` and the two discovery documents. They
// sit outside the OpenAPI contract, check their own token, and answer their own CORS, so `createApp`
// mounts them ahead of its CORS middleware. On Lambda they are buffered JSON, which is all they send.

const OAUTH_PUBLIC_PATH = /^\/api\/oauth\/(?:token|register|revoke)\/?$/

/** The app's own origins (the CORS list and its address) and those `src/mcp.ts` allows. */
function originAllowed(origin: string | undefined, definition: McpDefinition): boolean {
  if (!origin) return true
  const own = (config.corsAllowedOrigins ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
  try {
    if (config.homePageUrl) own.push(new URL(config.homePageUrl).origin)
  } catch {
    // no address configured
  }
  return own.includes(origin) || settingsOf(definition).allowedOrigins.includes(origin)
}

function json(res: Response, status: number, body: unknown, headers: Record<string, string> = {}): void {
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
  res.status(status).type('application/json').send(JSON.stringify(body))
}

function corsForMcp(req: Request, res: Response): void {
  const origin = req.headers.origin
  if (!origin) return
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version, Retry-After')
}

/** A `tools/call` for a declared tool the caller's scopes don't reach: the scopes it would need. */
export function missingScope(
  definition: McpDefinition,
  caller: Pick<McpCaller, 'scopes'>,
  body: unknown
): string | null {
  const message = body as { method?: unknown; params?: { name?: unknown } } | null
  if (!message || message.method !== 'tools/call' || typeof message.params?.name !== 'string') return null
  const tool = definition.tools.find((t) => t.name === message.params?.name)
  if (!tool) return null
  if (expandScopes(caller.scopes, definition.scopes).has(tool.scope)) return null
  return [...new Set([...caller.scopes, tool.scope])].join(' ')
}

/** Express → web `Request`, on the canonical MCP address: only the headers the protocol reads. */
function toWebRequest(req: Request): globalThis.Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (name === 'accept' || name.startsWith('mcp-')) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  // `globalThis`: `Request` here is Express's type.
  return new globalThis.Request(config.mcp.url || 'http://localhost/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(req.body ?? null),
  })
}

async function postMcp(req: Request, res: Response, definition: McpDefinition): Promise<void> {
  corsForMcp(req, res)
  if (!originAllowed(req.headers.origin, definition)) {
    json(res, 403, { error: 'forbidden_origin', error_description: 'This origin may not call this MCP server.' })
    return
  }
  const header = req.headers.authorization
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  const caller = presented ? await findCaller(presented, definition) : null
  if (!caller) {
    json(
      res,
      401,
      { error: 'invalid_token', error_description: 'Sign in to connect, or send a live personal token.' },
      {
        'WWW-Authenticate': bearerChallenge({
          scope: allScopes(definition),
          ...(presented ? { error: 'invalid_token' as const } : {}),
        }),
      }
    )
    return
  }

  const needed = missingScope(definition, caller, req.body)
  if (needed) {
    json(
      res,
      403,
      { error: 'insufficient_scope', error_description: `This connection may not use that tool. It needs: ${needed}.` },
      {
        'WWW-Authenticate': bearerChallenge({
          error: 'insufficient_scope',
          scope: needed,
          description: 'The connection needs more scopes for this tool',
        }),
      }
    )
    return
  }

  const { perMinute, perDay } = settingsOf(definition)
  const wait =
    (await hit(`acc:${caller.accountId}:m`, 60, perMinute)) ?? (await hit(`acc:${caller.accountId}:d`, 86_400, perDay))
  if (wait) {
    json(
      res,
      429,
      { error: 'rate_limited', error_description: 'Too many calls. Try again shortly.' },
      { 'Retry-After': String(wait) }
    )
    return
  }

  const response = await serveMcp(toWebRequest(req), definition, caller, req.body)
  response.headers.forEach((value, name) => {
    if (name === 'content-type' || name === 'allow' || name.startsWith('mcp-')) res.setHeader(name, value)
  })
  res.status(response.status).send(await response.text())
}

/** The declaration, or a 404 when the app declares no tools: an MCP route of nothing helps nobody. */
async function withDefinition(res: Response, next: (definition: McpDefinition) => Promise<void> | void): Promise<void> {
  const definition = await loadMcp()
  if (!definition) {
    json(res, 404, { error: 'not_found', error_description: 'This app declares no AI connector tools (src/mcp.ts).' })
    return
  }
  await next(definition)
}

const asyncRoute =
  (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    handler(req, res).catch(next)

/** Mounted by `createApp` while the service is on, ahead of its CORS middleware. */
export function registerMcpRoutes(app: express.Application): void {
  // Discovery documents and the public OAuth endpoints are for any client, browser ones included
  // (the MCP Inspector): `*` without credentials. No cookie is involved anywhere in them.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isPublic = req.path.startsWith('/.well-known/oauth-') || OAUTH_PUBLIC_PATH.test(req.path)
    if (!isPublic) return next()
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version')
      res.status(204).end()
      return
    }
    next()
  })

  const resource = asyncRoute((_req, res) =>
    withDefinition(res, (definition) => {
      res.setHeader('Cache-Control', 'public, max-age=300')
      json(res, 200, protectedResourceMetadata(definition))
    })
  )
  app.get('/.well-known/oauth-protected-resource', resource)
  app.get('/.well-known/oauth-protected-resource/mcp', resource)
  app.get(
    '/.well-known/oauth-authorization-server',
    asyncRoute((_req, res) =>
      withDefinition(res, (definition) => {
        res.setHeader('Cache-Control', 'public, max-age=300')
        json(res, 200, authorizationServerMetadata(definition))
      })
    )
  )

  app.options(
    '/mcp',
    asyncRoute((req, res) =>
      withDefinition(res, (definition) => {
        if (!originAllowed(req.headers.origin, definition)) {
          res.status(403).end()
          return
        }
        corsForMcp(req, res)
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID'
        )
        res.status(204).end()
      })
    )
  )
  app.post(
    '/mcp',
    asyncRoute((req, res) => withDefinition(res, (definition) => postMcp(req, res, definition)))
  )
  // The endpoint keeps no stream and no session (RFC 0153 §9.1).
  for (const method of ['get', 'delete', 'put', 'patch'] as const) {
    app[method]('/mcp', (_req: Request, res: Response) => {
      res.setHeader('Allow', 'POST, OPTIONS')
      json(res, 405, { error: 'method_not_allowed', error_description: 'Send one JSON-RPC message with POST.' })
    })
  }
  logger.info(`AI connectors: serving MCP at ${config.mcp.url}`)
}
