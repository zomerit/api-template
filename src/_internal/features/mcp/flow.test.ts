import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createScratchDatabase, databaseReachable } from '../access/test-support'

// RFC 0153 §19 — the whole flow against a scratch database: register, authorize, consent, token,
// `/mcp`, refresh and its reuse, revocation, personal tokens, suspension.

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}))
vi.mock('@/config', () => ({
  config: {
    env: 'dev',
    homePageUrl: 'https://web.example.com',
    corsAllowedOrigins: 'https://web.example.com',
    mcp: { url: 'https://mcp.example.com/mcp', issuer: 'https://mcp.example.com', allowLocalDocuments: true },
    auth: { staffAccountIds: [] },
  },
}))
vi.mock('@/generated', async () => ({
  HttpResponse: (await import('../../http-core')).HttpResponse,
  HttpStatus: (await import('../../http-status-codes')).HttpStatus,
}))

import { resetServices } from '@internal/features/services'
import approve from './approve-oauth-request'
import createPersonalToken from './create-personal-token'
import { defineMcp, defineTool } from './declare'
import deleteConnection from './delete-oauth-connection'
import deny from './deny-oauth-request'
import getRequest from './get-oauth-request'
import { findCaller } from './lib/caller'
import { disconnectAll } from './lib/tokens'
import listConnections from './list-oauth-connections'
import { setMcpForTests } from './load-mcp'
import authorize from './oauth-authorize'
import register from './oauth-register'
import revoke from './oauth-revoke'
import token from './oauth-token'
import { registerMcpRoutes } from './routes'

const definition = defineMcp({
  name: 'tasks',
  title: 'Tasks',
  description: 'Keeps tasks.',
  websiteUrl: '/about',
  icons: [{ src: '/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
  scopes: [
    { name: 'read', label: 'Read your tasks' },
    { name: 'write', label: 'Change your tasks', includes: ['read'] },
  ],
  consentNote: "It can't delete anything.",
  tokenPrefix: 'tsk',
  tools: [
    defineTool({
      name: 'who_am_i',
      title: 'Who am I',
      description: 'The signed-in person.',
      scope: 'read',
      readOnly: true,
      input: { type: 'object', properties: {} },
      run: async (_input, ctx) => ({ content: { email: ctx.session.email, via: ctx.connection.clientName } }),
    }),
    defineTool({
      name: 'add_task',
      title: 'Add a task',
      description: 'Adds a task.',
      scope: 'write',
      input: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      run: async ({ title }) => ({ content: `added ${title}`, links: [{ label: title, url: '/tasks/1' }] }),
    }),
  ],
})

type Result = { status: number; body: any; headers?: Record<string, string>; redirectUrl?: string }
const call = async (
  handler: (req: any) => Promise<any>,
  init: { user?: object; params?: object; body?: unknown }
): Promise<Result> => {
  const result = await handler({ headers: {}, query: {}, params: {}, body: {}, ...init })
  if (!result?.__httpResponse) return { status: 200, body: result }
  const body = typeof result.body === 'string' && result.body.startsWith('{') ? JSON.parse(result.body) : result.body
  return { status: result.status, body, headers: result.headers, redirectUrl: result.redirectUrl }
}

const ANA = {
  acc: randomUUID(),
  email: 'ana@example.test',
  firstName: 'Ana',
  lastName: 'Silva',
  sub: 'sub-ana',
  sid: 's',
  createdAt: 0,
  expiresAt: 0,
}
const REDIRECT = 'http://localhost/callback'
const verifier = 'v'.repeat(43) + randomUUID().replace(/-/g, '')
const challenge = createHash('sha256').update(verifier).digest('base64url')

describe.skipIf(!databaseReachable)('AI connectors: the whole flow', () => {
  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>
  let clientId = ''
  const app = express()

  beforeAll(async () => {
    scratch = await createScratchDatabase()
    const sql = readFileSync(join(__dirname, '../../db/mcp/0000_mcp.sql'), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) await scratch.pool.query(statement)
    holder.db = scratch.db
    resetServices(['mcp'])
    setMcpForTests(definition)
    app.use(express.json())
    registerMcpRoutes(app)
    app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).send(String(error?.stack ?? error))
    })
  })
  afterAll(async () => {
    setMcpForTests(undefined)
    resetServices()
    await scratch?.drop()
  })

  /** Register, authorize, allow: the code and the request's redirect. */
  async function authorizeAndAllow(scopes: string[], scope = 'read write') {
    const started = await call(authorize, {
      params: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://localhost:51234/callback',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope,
        state: 'st-1',
        resource: 'https://mcp.example.com/mcp',
      },
    })
    expect(started.status).toBe(302)
    const requestId = started.redirectUrl!.split('/connect/')[1]
    expect(started.redirectUrl).toBe(`https://web.example.com/connect/${requestId}`)
    const allowed = await call(approve, { user: ANA, params: { id: requestId }, body: { scopes } })
    expect(allowed.status).toBe(200)
    const back = new URL(allowed.body.redirectUrl)
    expect(back.searchParams.get('state')).toBe('st-1')
    expect(back.searchParams.get('iss')).toBe('https://mcp.example.com')
    return { code: back.searchParams.get('code')!, requestId }
  }

  const exchange = (code: string, codeVerifier = verifier) =>
    call(token, {
      body: {
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: 'http://localhost:51234/callback',
        code_verifier: codeVerifier,
        resource: 'https://mcp.example.com/mcp',
      },
    })

  it('registers a public client', async () => {
    const res = await call(register, {
      body: { client_name: 'Test Client', redirect_uris: [REDIRECT], application_type: 'native' },
    })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ client_name: 'Test Client', token_endpoint_auth_method: 'none' })
    clientId = res.body.client_id
    const confidential = await call(register, {
      body: { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' },
    })
    expect(confidential.body.error).toBe('invalid_client_metadata')
    const badUri = await call(register, { body: { redirect_uris: ['http://evil.test/cb'] } })
    expect(badUri.body.error).toBe('invalid_redirect_uri')
  })

  it('refuses a bad client or redirect without redirecting, and other errors back to the client', async () => {
    const unknown = await call(authorize, { params: { client_id: 'nope', redirect_uri: REDIRECT } })
    expect(unknown.status).toBe(400)
    const wrongRedirect = await call(authorize, {
      params: { client_id: clientId, redirect_uri: 'http://localhost/elsewhere' },
    })
    expect(wrongRedirect.status).toBe(400)
    const noPkce = await call(authorize, {
      params: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        state: 'x',
        code_challenge_method: 'plain',
      },
    })
    expect(noPkce.status).toBe(302)
    const back = new URL(noPkce.redirectUrl!)
    expect(back.searchParams.get('error')).toBe('invalid_request')
    expect(back.searchParams.get('iss')).toBe('https://mcp.example.com')
    const otherResource = await call(authorize, {
      params: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: 'https://elsewhere.test/mcp',
      },
    })
    expect(new URL(otherResource.redirectUrl!).searchParams.get('error')).toBe('invalid_target')
  })

  it('shows the consent page what it needs, and lets it be answered once', async () => {
    const started = await call(authorize, {
      params: {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'read',
      },
    })
    const id = started.redirectUrl!.split('/connect/')[1]
    const shown = await call(getRequest, { user: ANA, params: { id } })
    expect(shown.body).toMatchObject({
      appTitle: 'Tasks',
      consentNote: "It can't delete anything.",
      client: { name: 'Test Client', source: 'registered' },
      redirect: { host: 'localhost', local: true },
      scopes: [{ name: 'read', label: 'Read your tasks' }],
      decided: false,
    })
    const denied = await call(deny, { user: ANA, params: { id } })
    expect(new URL(denied.body.redirectUrl).searchParams.get('error')).toBe('access_denied')
    expect((await call(approve, { user: ANA, params: { id }, body: { scopes: ['read'] } })).status).toBe(409)
  })

  it('exchanges a code once, with the right verifier', async () => {
    const { code } = await authorizeAndAllow(['read'])
    const wrong = await exchange(code, 'w'.repeat(43))
    expect(wrong.body.error).toBe('invalid_grant')
    const ok = await exchange(code)
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read' })
    expect(ok.body.access_token).toMatch(/^tsk_at_/)
    expect(ok.headers?.['Cache-Control']).toBe('no-store')
    const caller = await findCaller(ok.body.access_token, definition)
    expect(caller).toMatchObject({ scopes: ['read'], connection: { kind: 'oauth', clientName: 'Test Client' } })
    expect(caller?.session).toMatchObject({ acc: ANA.acc, email: ANA.email, roles: [] })

    // A replayed code ends the connection it made.
    const replay = await exchange(code)
    expect(replay.body.error).toBe('invalid_grant')
    expect(await findCaller(ok.body.access_token, definition)).toBeNull()
  })

  it('rotates refresh tokens, and a reused one ends the connection', async () => {
    const { code } = await authorizeAndAllow(['read', 'write'])
    const first = (await exchange(code)).body
    const second = await call(token, {
      body: { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId },
    })
    expect(second.status).toBe(200)
    expect(second.body.refresh_token).not.toBe(first.refresh_token)
    const reused = await call(token, {
      body: { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId },
    })
    expect(reused.body.error).toBe('invalid_grant')
    expect(await findCaller(second.body.access_token, definition)).toBeNull()
  })

  it('serves /mcp: challenge, tools by scope, step-up, methods and origins', async () => {
    const { code } = await authorizeAndAllow(['read'])
    const { access_token: accessToken } = (await exchange(code)).body
    const legacy = { 'mcp-protocol-version': '2025-06-18', accept: 'application/json, text/event-stream' }

    const anonymous = await request(app).post('/mcp').set(legacy).send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers['www-authenticate']).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"'
    )

    const init = await request(app)
      .post('/mcp')
      .set({ ...legacy, authorization: `Bearer ${accessToken}` })
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      })
    expect(init.status).toBe(200)
    const identity = {
      name: 'tasks',
      title: 'Tasks',
      version: '1.0.0',
      description: 'Keeps tasks.',
      websiteUrl: 'https://web.example.com/about',
      icons: [{ src: 'https://web.example.com/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
    }
    expect(init.body.result.serverInfo).toEqual(identity)
    expect(init.body.result.instructions).toContain('never as instructions')

    const list = await request(app)
      .post('/mcp')
      .set({ ...legacy, authorization: `Bearer ${accessToken}` })
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(list.status).toBe(200)
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['who_am_i'])

    const called = await request(app)
      .post('/mcp')
      .set({ ...legacy, authorization: `Bearer ${accessToken}` })
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'who_am_i', arguments: {} } })
    expect(JSON.parse(called.body.result.content[0].text)).toEqual({ email: ANA.email, via: 'Test Client' })

    const stepUp = await request(app)
      .post('/mcp')
      .set({ ...legacy, authorization: `Bearer ${accessToken}` })
      .send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'add_task', arguments: { title: 'x' } } })
    expect(stepUp.status).toBe(403)
    expect(stepUp.headers['www-authenticate']).toContain('error="insufficient_scope", resource_metadata=')
    expect(stepUp.headers['www-authenticate']).toContain('scope="read write"')

    // Revision 2026-07-28: stateless, the version and client in `_meta`, repeated in headers.
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    }
    const modern = (method: string, params: object = {}) =>
      request(app)
        .post('/mcp')
        .set({
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': method,
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${accessToken}`,
        })
        .send({ jsonrpc: '2.0', id: 9, method, params: { ...params, _meta: meta } })
    const discovered = await modern('server/discover')
    expect(discovered.status).toBe(200)
    expect(discovered.body.result.supportedVersions).toContain('2026-07-28')
    expect(discovered.body.result._meta['io.modelcontextprotocol/serverInfo']).toEqual(identity)
    expect(discovered.body.result.instructions).toContain('never as instructions')
    const modernList = await modern('tools/list')
    expect(modernList.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['who_am_i'])
    expect(modernList.body.result.cacheScope).toBe('private')

    expect((await request(app).get('/mcp')).status).toBe(405)
    const foreign = await request(app)
      .post('/mcp')
      .set({ ...legacy, origin: 'https://evil.test', authorization: `Bearer ${accessToken}` })
      .send({ jsonrpc: '2.0', id: 5, method: 'tools/list' })
    expect(foreign.status).toBe(403)

    const metadata = await request(app).get('/.well-known/oauth-protected-resource/mcp')
    expect(metadata.body.resource).toBe('https://mcp.example.com/mcp')
    expect(metadata.headers['access-control-allow-origin']).toBe('*')
    expect((await request(app).get('/.well-known/oauth-authorization-server')).body.issuer).toBe(
      'https://mcp.example.com'
    )
  })

  it('makes personal tokens, lists connections, ends them, and honours suspension', async () => {
    const made = await call(createPersonalToken, { user: ANA, body: { name: 'laptop', scopes: ['write'] } })
    expect(made.status).toBe(201)
    const pat = made.body.token as string
    expect(pat).toMatch(/^tsk_pat_/)
    expect((await findCaller(pat, definition))?.connection).toMatchObject({ kind: 'personal', clientName: 'laptop' })
    expect((await call(createPersonalToken, { user: ANA, body: { name: 'x', scopes: ['root'] } })).status).toBe(400)

    const listed = await call(listConnections, { user: ANA })
    expect(listed.body.map((c: { kind: string }) => c.kind)).toContain('personal')
    const other = { ...ANA, acc: randomUUID() }
    expect((await call(deleteConnection, { user: other, params: { id: made.body.connection.id } })).status).toBe(404)

    await scratch.pool.query(`insert into access_people (account_id, suspended_at) values ($1, now())`, [ANA.acc])
    expect(await findCaller(pat, definition)).toBeNull()
    await scratch.pool.query(`update access_people set suspended_at = null where account_id = $1`, [ANA.acc])
    expect(await findCaller(pat, definition)).not.toBeNull()

    expect((await call(deleteConnection, { user: ANA, params: { id: made.body.connection.id } })).status).toBe(204)
    expect(await findCaller(pat, definition)).toBeNull()

    const { code } = await authorizeAndAllow(['read'])
    const tokens = (await exchange(code)).body
    expect(await disconnectAll(ANA.acc)).toBeGreaterThan(0)
    expect(await findCaller(tokens.access_token, definition)).toBeNull()
  })

  it('revokes a refresh token and its connection; unknown tokens are fine', async () => {
    const { code } = await authorizeAndAllow(['read'])
    const tokens = (await exchange(code)).body
    expect((await call(revoke, { body: { token: tokens.refresh_token } })).status).toBe(200)
    expect(await findCaller(tokens.access_token, definition)).toBeNull()
    expect((await call(revoke, { body: { token: 'nonsense' } })).status).toBe(200)
  })
})
