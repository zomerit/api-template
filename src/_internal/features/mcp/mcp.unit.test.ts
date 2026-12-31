import { createHash } from 'node:crypto'
import express from 'express'
import { middleware as OpenApiValidator } from 'express-openapi-validator'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app', () => ({ db: {}, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('@/config', () => ({
  config: {
    homePageUrl: 'https://web.example.com',
    corsAllowedOrigins: 'https://web.example.com',
    mcp: { url: 'https://mcp.example.com/mcp', issuer: 'https://mcp.example.com', allowLocalDocuments: false },
  },
}))

import { openapi } from '@/generated/openapi-spec'
import { mcpConfig } from '@internal/config'
import { defineMcp, defineTool, type McpDefinition } from './declare'
import { McpConfigError } from './errors'
import { serverInfoOf } from './lib/build-server'
import { cacheSeconds, parseClientDocument } from './lib/clients'
import { isLoopbackAddress, isPublicAddress } from './lib/ip-ranges'
import {
  authorizationServerMetadata,
  bearerChallenge,
  protectedResourceMetadata,
  resourceMetadataUrl,
} from './lib/metadata'
import { describeRedirect, isAllowedRedirectUri, redirectUriMatches } from './lib/redirect-uri'
import { expandScopes, parseRequestedScopes, reachableTools } from './lib/scopes'
import { hashSecret, isS256Challenge, newSecret, verifyS256 } from './lib/secrets'
import { missingScope } from './routes'

const tool = (name: string, scope: string) =>
  defineTool({
    name,
    title: name,
    description: `The ${name} tool.`,
    scope,
    input: { type: 'object', properties: {} },
    run: async () => ({ content: 'ok' }),
  })

const definition: McpDefinition = defineMcp({
  name: 'tasks',
  title: 'Tasks',
  scopes: [
    { name: 'read', label: 'Read' },
    { name: 'write', label: 'Write', includes: ['read'] },
    { name: 'admin', label: 'Admin', includes: ['write'] },
  ],
  tools: [tool('list_tasks', 'read'), tool('add_task', 'write'), tool('wipe', 'admin')],
})

describe('defineMcp', () => {
  const base = { name: 'x', title: 'X', scopes: [{ name: 'read', label: 'Read' }], tools: [] }
  it.each([
    ['a duplicate tool', { ...base, tools: [tool('a', 'read'), tool('a', 'read')] }, /declared twice/],
    ['a bad tool name', { ...base, tools: [tool('Bad-Name', 'read')] }, /must match/],
    ['an undeclared scope', { ...base, tools: [tool('a', 'write')] }, /isn't declared/],
    [
      'an undeclared include',
      { ...base, scopes: [{ name: 'read', label: 'R', includes: ['nope'] }] },
      /isn't declared/,
    ],
    ['no scopes', { ...base, scopes: [] }, /at least one scope/],
    ['a bad prefix', { ...base, tokenPrefix: 'Otopic1' }, /tokenPrefix/],
    ['a limit too high', { ...base, limits: { perMinute: 301 } }, /perMinute/],
    ['a bad origin', { ...base, allowedOrigins: ['https://x.test/path'] }, /origin/],
    ['an icon with no src', { ...base, icons: [{ src: '  ' }] }, /icon needs a `src`/],
    ['a bad icon size', { ...base, icons: [{ src: '/i.png', sizes: ['big'] }] }, /512x512/],
    ['a website that is not a URL', { ...base, websiteUrl: 'otopic.com' }, /websiteUrl/],
    ['a non-object input', { ...base, tools: [{ ...tool('a', 'read'), input: { type: 'string' } }] }, /type "object"/],
  ])('refuses %s', (_, value, message) => {
    expect(() => defineMcp(value as McpDefinition)).toThrow(McpConfigError)
    expect(() => defineMcp(value as McpDefinition)).toThrow(message)
  })
})

describe('scopes', () => {
  it('follows includes transitively', () => {
    expect([...expandScopes(['admin'], definition.scopes)].sort()).toEqual(['admin', 'read', 'write'])
    expect([...expandScopes(['read'], definition.scopes)]).toEqual(['read'])
  })
  it('drops unknown asked scopes, and asks for all when none is known', () => {
    expect(parseRequestedScopes('read bogus read', definition.scopes)).toEqual(['read'])
    expect(parseRequestedScopes(undefined, definition.scopes)).toEqual(['read', 'write', 'admin'])
    expect(parseRequestedScopes('bogus', definition.scopes)).toEqual(['read', 'write', 'admin'])
  })
  it('lists the tools a grant reaches, in order', () => {
    expect(reachableTools(definition, ['write']).map((t) => t.name)).toEqual(['list_tasks', 'add_task'])
  })
  it('asks for a step-up only for a declared tool out of reach', () => {
    const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } })
    expect(missingScope(definition, { scopes: ['read'] }, call('add_task'))).toBe('read write')
    expect(missingScope(definition, { scopes: ['write'] }, call('add_task'))).toBeNull()
    expect(missingScope(definition, { scopes: ['read'] }, call('nope'))).toBeNull()
    expect(missingScope(definition, { scopes: ['read'] }, { method: 'tools/list' })).toBeNull()
  })
})

describe('redirect URIs', () => {
  it('allows https, loopback http, and app schemes for native clients only', () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback', 'web')).toBe(true)
    expect(isAllowedRedirectUri('http://localhost:33418/callback', 'native')).toBe(true)
    expect(isAllowedRedirectUri('http://127.0.0.1/cb', 'web')).toBe(true)
    expect(isAllowedRedirectUri('http://example.com/cb', 'web')).toBe(false)
    expect(isAllowedRedirectUri('cursor://anysphere.cursor-retrieval/oauth', 'native')).toBe(true)
    expect(isAllowedRedirectUri('cursor://anysphere.cursor-retrieval/oauth', 'web')).toBe(false)
    expect(isAllowedRedirectUri('javascript:alert(1)', 'native')).toBe(false)
    expect(isAllowedRedirectUri('https://x.test/cb#frag', 'web')).toBe(false)
    expect(isAllowedRedirectUri('https://user:pw@x.test/cb', 'web')).toBe(false)
  })
  it('matches exactly, except the port of a loopback address', () => {
    expect(redirectUriMatches(['https://a.test/cb'], 'https://a.test/cb')).toBe(true)
    expect(redirectUriMatches(['https://a.test/cb'], 'https://a.test/cb/')).toBe(false)
    expect(redirectUriMatches(['http://localhost/callback'], 'http://localhost:51234/callback')).toBe(true)
    expect(redirectUriMatches(['http://localhost/callback'], 'http://localhost:51234/other')).toBe(false)
    expect(redirectUriMatches(['http://127.0.0.1/cb'], 'http://localhost:5/cb')).toBe(false)
  })
  it('says when the person is sent to an app on this computer', () => {
    expect(describeRedirect('https://claude.ai/cb')).toEqual({ host: 'claude.ai', local: false })
    expect(describeRedirect('http://localhost:3000/cb')).toEqual({ host: 'localhost', local: true })
    expect(describeRedirect('cursor://x/y')).toEqual({ host: 'cursor', local: true })
  })
})

describe('addresses', () => {
  it.each([
    '10.0.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '169.254.170.2',
    '172.16.5.4',
    '192.168.1.1',
    '100.64.0.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '64:ff9b:1::a00:1',
    '2001:0:a00:1::1',
    '2002:a00:1::1',
    'fec0::1',
    '0.0.0.0',
  ])('refuses %s', (ip) => expect(isPublicAddress(ip)).toBe(false))
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPublicAddress(ip)).toBe(true)
  )
  it('knows loopback', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('8.8.8.8')).toBe(false)
  })
})

describe('secrets and PKCE', () => {
  it('makes prefixed secrets and stores only their hash', () => {
    const secret = newSecret('otp', 'at')
    expect(secret).toMatch(/^otp_at_[A-Za-z0-9_-]{43}$/)
    expect(hashSecret(secret)).toBe(createHash('sha256').update(secret).digest('hex'))
  })
  it('verifies S256', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    expect(isS256Challenge(challenge)).toBe(true)
    expect(verifyS256(verifier, challenge)).toBe(true)
    expect(verifyS256(`${verifier}x`, challenge)).toBe(false)
    expect(verifyS256('short', challenge)).toBe(false)
    expect(isS256Challenge('plain')).toBe(false)
  })
})

describe('server identity', () => {
  it('sends only name, title and version when nothing else is declared', () => {
    expect(serverInfoOf(definition)).toEqual({ name: 'tasks', title: 'Tasks', version: '1.0.0' })
  })

  it('makes an icon and a website path absolute against the app', () => {
    const branded = defineMcp({
      ...definition,
      version: '2.1.0',
      description: 'Keeps tasks.',
      websiteUrl: '/about',
      icons: [{ src: '/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
    })
    expect(serverInfoOf(branded)).toEqual({
      name: 'tasks',
      title: 'Tasks',
      version: '2.1.0',
      description: 'Keeps tasks.',
      websiteUrl: 'https://web.example.com/about',
      icons: [{ src: 'https://web.example.com/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] }],
    })
  })

  it('leaves an absolute website and icon alone', () => {
    const branded = defineMcp({
      ...definition,
      websiteUrl: 'https://otopic.test',
      icons: [{ src: 'https://cdn.test/i.svg', mimeType: 'image/svg+xml', sizes: ['any'] }],
    })
    expect(serverInfoOf(branded)).toMatchObject({
      websiteUrl: 'https://otopic.test',
      icons: [{ src: 'https://cdn.test/i.svg', mimeType: 'image/svg+xml', sizes: ['any'] }],
    })
  })
})

describe('client documents', () => {
  const url = 'https://claude.ai/oauth/mcp-client.json'
  const doc = { client_id: url, client_name: '  Claude  ', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }
  it('accepts a document that names itself', () => {
    expect(parseClientDocument(url, doc)).toMatchObject({ name: 'Claude', applicationType: 'web' })
  })
  it('accepts a client that prefers another method but also supports none', () => {
    const chatgpt = {
      ...doc,
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    }
    expect(parseClientDocument(url, chatgpt)).toMatchObject({ name: 'Claude' })
  })
  it.each([
    ['another client_id', { ...doc, client_id: 'https://evil.test/x.json' }, /different client_id/],
    ['no name', { ...doc, client_name: '' }, /client_name/],
    ['no usable redirect', { ...doc, redirect_uris: ['http://evil.test/cb'] }, /redirect_uris/],
    ['a confidential client', { ...doc, token_endpoint_auth_method: 'client_secret_basic' }, /public clients/],
    ['not an object', ['x'], /JSON object/],
  ])('refuses %s', (_, value, message) => expect(() => parseClientDocument(url, value)).toThrow(message))
  it('caches between five minutes and a day', () => {
    expect(cacheSeconds(undefined)).toBe(300)
    expect(cacheSeconds('public, max-age=10')).toBe(300)
    expect(cacheSeconds('max-age=3600')).toBe(3600)
    expect(cacheSeconds('max-age=999999')).toBe(86400)
  })
})

describe('authorization parameters', () => {
  // What the api's validator refuses never reaches the handler, so the client gets a bare 400 where
  // OAuth has an error for its redirect URI. Checked on the generated spec, as `createApp` does.
  const path = '/api/oauth/authorize'
  const app = express()
  app.use(
    OpenApiValidator({
      apiSpec: { ...openapi, paths: { [path]: openapi.paths?.[path] } } as never,
      validateRequests: true,
      validateResponses: false,
      ignoreUndocumented: true,
    })
  )
  app.get(path, (req, res) => void res.json(req.query))
  app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: unknown) => {
    res.status(error.status ?? 500).json({ refused: error.message })
  })

  it.each([
    ['response_type', 'code+id_token', 'code id_token'],
    ['client_id', 'https://chatgpt.com/oauth/client.json', 'https://chatgpt.com/oauth/client.json'],
    ['redirect_uri', 'http://localhost:51234/callback', 'http://localhost:51234/callback'],
    ['scope', 'read+write', 'read write'],
    ['state', 'a+b/c==', 'a b/c=='],
    ['resource', 'https://mcp.example.com/mcp', 'https://mcp.example.com/mcp'],
  ])('takes %s the way clients encode it', async (name, sent, value) => {
    expect((await request(app).get(`${path}?${name}=${sent}`)).body).toEqual({ [name]: value })
  })
  it('ignores the parameters it does not know', async () => {
    const res = await request(app).get(`${path}?client_id=x&ui_locales=nl&prompt=consent&login_hint=ana&nonce=n1`)
    expect(res.body).toMatchObject({ client_id: 'x' })
  })
})

describe('discovery', () => {
  it('names the MCP address and its issuer', () => {
    expect(protectedResourceMetadata(definition)).toMatchObject({
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: ['https://mcp.example.com'],
      scopes_supported: ['read', 'write', 'admin'],
    })
    const as = authorizationServerMetadata(definition)
    expect(as).toMatchObject({
      issuer: 'https://mcp.example.com',
      token_endpoint: 'https://mcp.example.com/api/oauth/token',
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    })
    expect(resourceMetadataUrl()).toBe('https://mcp.example.com/.well-known/oauth-protected-resource/mcp')
  })
  it('challenges with the resource metadata and the scopes', () => {
    expect(bearerChallenge({ scope: 'read write' })).toBe(
      'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="read write"'
    )
    expect(bearerChallenge({ scope: 'read write', error: 'insufficient_scope' })).toMatch(
      /^Bearer error="insufficient_scope"/
    )
  })
})

describe('mcpConfig', () => {
  it('prefers the env, then the MCP name, then the server address', () => {
    expect(mcpConfig('http://localhost:3400/mcp', 'mcp.x.com', 'https://web.x.com', 'dev')).toEqual({
      url: 'http://localhost:3400/mcp',
      issuer: 'http://localhost:3400',
      allowLocalDocuments: true,
    })
    expect(mcpConfig(undefined, 'mcp.x.com', 'https://web.x.com', 'prod').url).toBe('https://mcp.x.com/mcp')
    expect(mcpConfig(undefined, undefined, 'https://web.x.com/', 'prod')).toEqual({
      url: 'https://web.x.com/mcp',
      issuer: 'https://web.x.com',
      allowLocalDocuments: false,
    })
  })
})
