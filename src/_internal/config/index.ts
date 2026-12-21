import { loadSsmParams } from '@internal/utils/load-ssm-params' // Import directly to avoid circular dependency
import { trimTrailing } from '@internal/utils/trim-trailing'
import {
  DEFAULT_REFRESH_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
  FILES_DEFAULT_ALLOWED_CONTENT_TYPES,
  SSM_PARAM__OIDC_ISSUER,
  SSM_PARAM_CORS_ALLOWED_ORIGINS,
  SSM_PARAM_CSP_ALLOWLIST,
  SSM_PARAM_DB_HOST,
  SSM_PARAM_DB_NAME,
  SSM_PARAM_DB_PASS,
  SSM_PARAM_DB_PORT,
  SSM_PARAM_DB_USER,
  SSM_PARAM_DOMAIN_NAME,
  SSM_PARAM_MCP_DOMAIN_NAME,
  SSM_PARAM_FILES_ALLOWED_CONTENT_TYPES,
  SSM_PARAM_FILES_BUCKET,
  SSM_PARAM_FILES_MAX_SIZE_MB,
  SSM_PARAM_FILES_MODE,
  SSM_PARAM_FILES_PUBLIC_BASE,
  SSM_PARAM_FILES_QUOTA_GB,
  SSM_PARAM_REFRESH_TTL_SECONDS,
  SSM_PARAM_SAPILON_API_URL,
  SSM_PARAM_SAPILON_KEY,
  SSM_PARAM_SECRETS,
  SSM_PARAM_ADMIN_ACCOUNT_IDS,
  SSM_PARAM_AUTH_PROVIDERS,
  SSM_PARAM_AUTH_SIGN_UP_MODE,
  SSM_PARAM_SESSION_TTL_SECONDS,
  SSM_PARAM_STUDIO_PUBLIC_KEYS,
  SSM_PARAM_TOKEN_SECRET,
  SSM_PARAM_VAPID_PRIVATE_KEY,
  SSM_PARAM_VAPID_PUBLIC_KEY,
} from '@/constants'
import Joi from 'joi'
import path from 'path'
import { Client } from 'openid-client'
import { initOidcConfig } from './init-oidc-config'
import { loadProjectSecrets } from './project-secrets'

export type OidcConfig = {
  issuer: string
  clientId: string
  clientSecret: string
  scopes: string
  loginCallbackUrl: string
  authTimeTolerance: number
  /** Where the provider publishes its signing keys — the discovery document's `jwks_uri`. */
  jwksUri: string
  client: Client
}

export type ConfigBase = {
  /** RFC 0114 §8 — the project's own secrets; read them through `secrets.get(name)`, never from here. */
  secrets: Readonly<Record<string, string>>
  port: number
  env: string
  region: string
  ssmParams: Record<string, string>
  runningOnLambda: boolean
  /**
   * Proxies in front of the app, for Express's `trust proxy` (the client IP rate limiting keys on).
   * 1 behind API Gateway or a single proxy; the container task sets 2 (CloudFront, then its load
   * balancer) so every visitor behind the same edge doesn't share a bucket.
   */
  trustProxyHops: number
  projectName: string
  homePageUrl: string
  corsAllowedOrigins: string
  /**
   * RFC 0153 §11.1 — AI connectors. `url` is the server's one MCP address (env `MCP_URL`, then the
   * SSM `mcp-domain-name` the Domains page writes, then `/mcp` on the server's address); `issuer` is
   * its origin. `allowLocalDocuments` lets a local checkout fetch a client document from localhost.
   */
  mcp: { url: string; issuer: string; allowLocalDocuments: boolean }
  apiTextBodySizeLimit: string
  authTokenSecret: string
  auth: {
    /**
     * Lifetime of a signed-in session, in seconds: the bearer token expires with it and the next
     * api call answers 401, which sends the browser back through sign-in. Env `SESSION_TTL_SECONDS`
     * or SSM `session-ttl-seconds`; 12 hours by default.
     */
    sessionTtlSeconds: number
    /**
     * How long a sign-in stays refreshable (RFC 0103): the lifetime of the refresh cookie that lets
     * `/auth/refresh` mint a new session without the user signing in again. Env
     * `REFRESH_TTL_SECONDS` or SSM `refresh-ttl-seconds`; 30 days by default. `0` turns it off —
     * no cookie, and a lapsed session signs in again as before.
     */
    refreshTtlSeconds: number
    /**
     * Account ids that hold the `staff` role — the backoffice. Routes marked `x-roles: [staff]`
     * answer 403 to everyone else. Checked on every request, so removing an id takes effect at
     * once rather than when the session expires. Env `ADMIN_ACCOUNT_IDS` or SSM
     * `admin-account-ids`, comma-separated; empty by default.
     */
    staffAccountIds: string[]
    /**
     * Whether an account on `staffAccountIds` holds `staff` on this request. Unset, the list alone
     * decides. An app sets it in code (never from env) to ask for more, such as a second sign-in
     * factor; a hook that answers false or throws withholds the role.
     */
    staffGuard?: (session: { acc: string; email: string }) => Promise<boolean>
    /**
     * Whether people may create their own accounts (RFC 0121): `invite` unless the owner chose open
     * sign-up. The iOS app's sign-in screen shows "Create account" only when `open` (RFC 0135 §5.1).
     * Env `AUTH_SIGN_UP_MODE` or SSM `auth-sign-up-mode`.
     */
    signUpMode: 'open' | 'invite'
    /** The pool's other sign-in providers (`Google`, `Microsoft`, …). Env `AUTH_PROVIDERS` or SSM `auth-providers`. */
    providers: string[]
  }
  serverTimeZone: number
  databaseUrl: string
  cloudWatchLogPath: string
  httpRequestTimeout: number

  /** Sign-in through the identity provider; `null` where none is configured (the Build Server, a local checkout). */
  oidc: OidcConfig | null

  swagger: {
    title: string
    path: string
    explorer: boolean
    customCss: string
  }

  logging: {
    logApiRequest: boolean
    logApiResponse: boolean
    excludedPaths: string[]
  }

  // RFC 0062 §5 — hardening numbers live in config, not inline in middleware code. The CSP
  // allowlist is the seam packs/integrations (0052) push extra script/connect/img sources
  // into; per-route-class rate limits follow the route's auth requirement (see
  // `_internal/app/rate-limit-classes.ts` for how a request resolves to a class).
  security: {
    cspAllowlist: string[]
    rateLimits: {
      auth: { windowMs: number; max: number }
      public: { windowMs: number; max: number }
      authed: { windowMs: number; max: number }
      oauth: { windowMs: number; max: number }
    }
  }

  // RFC 0073 — the File service. `mode` picks the transport and nothing else in the app ever
  // branches on it: `s3` once the service has been enabled for this environment (the `files-*`
  // params exist in SSM), `local` otherwise. The Build server has no AWS access by design, so
  // there objects live on its disk and the upload/download URLs are plain api routes — file
  // features are fully working in Build without the service being enabled anywhere.
  files: {
    mode: 'local' | 's3'
    /**
     * Whether this environment takes its config from SSM — true on a provisioned Rehearsal or
     * Live server, false on the Build sandbox and in a local checkout. The local transport is
     * only ever legitimate where this is false, so `mode: 'local'` together with this being
     * true means storage was never provisioned here (RFC 0073 §5.3).
     */
    provisionedEnv: boolean
    /** Key prefix, so several api apps in one project never collide (RFC 0073 §4). */
    appKey: string
    bucket: string
    /** Base URL that `visibility: 'public'` objects are served from. */
    publicBaseUrl: string
    maxSizeMb: number
    quotaGb: number
    /** Comma-separated matcher: `*` wildcard, `image/*` prefix, `!type` denies and wins. */
    allowedContentTypes: string
    /** Where the local transport keeps objects on disk. Unused when `mode` is `s3`. */
    localDir: string
    /** How long a private read URL stays valid, in seconds. */
    urlTtlSeconds: number
  }

  // RFC 0107 — Web Push for the Notifications service. Env `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`,
  // or SSM `vapid-public-key` / `vapid-private-key`. `isConfigured` is false without them (the Build
  // sandbox, a local checkout, a server set up before the service): `notify` then logs what it would
  // have pushed instead of failing.
  push: {
    isConfigured: boolean
    publicKey: string
    privateKey: string
    /** Who the push services contact about this sender — the site's https URL, or a mailto:. */
    subject: string
  }

  // RFC 0111 §7.1 — the Zomerit key: how the app authenticates to Zomerit's gateways (integrations,
  // AI). Env `SAPILON_KEY` (the Build Server), or SSM `sapilon-key` (written at publish). `isConfigured`
  // is false without it — `integrations.isConnected` then answers false instead of failing.
  sapilon: {
    isConfigured: boolean
    key: string
    /**
     * Origin of the hosted provider's api; the gateways live under `/api/…` on it. Env
     * `SAPILON_API_URL` (the Build Server), or SSM `sapilon-api-url` (written at publish beside the
     * key). **No default** — a template that named its provider would be wrong the day that provider
     * moves, and wrong in every copy of a public template (RFC 0155 task 6).
     */
    apiUrl: string
  }

  // RFC 0124 §6.2 — how this server recognises Zomerit's Studio. `publicKeys` is `{ [kid]: PEM }`
  // from env `STUDIO_PUBLIC_KEYS` or SSM `studio-public-keys` (publish writes it); empty means no
  // Studio token verifies. `audience` is `<project>:<env>` (env `STUDIO_AUDIENCE` overrides it, as a
  // Build Server's is set for it), the only audience a token for this server carries.
  studio: {
    publicKeys: Record<string, string>
    audience: string
  }
}

type EnvVars = {
  PROJECT_NAME: string
  AWS_REGION: string
  NODE_ENV: string
  PORT?: number
  TRUST_PROXY_HOPS?: number
  API_ROUTE_PREFIX?: string
  HOME_PAGE_URL?: string
  DATABASE_URL?: string
  TOKEN_SECRET?: string
  SESSION_TTL_SECONDS?: number
  REFRESH_TTL_SECONDS?: number
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
  SAPILON_KEY?: string
  SAPILON_API_URL?: string
  STUDIO_PUBLIC_KEYS?: string
  STUDIO_AUDIENCE?: string
  MCP_URL?: string
} & NodeJS.ProcessEnv

export type BaseConfigContext = {
  config: ConfigBase
  envVars: EnvVars
  ssmParams: Record<string, string>
  prefix: string
}

const envVarsSchema = Joi.object()
  .keys({
    PROJECT_NAME: Joi.string().required(),
    AWS_REGION: Joi.string().required(),
    NODE_ENV: Joi.string().required(),
    PORT: Joi.number(),
    TRUST_PROXY_HOPS: Joi.number().integer().min(0),
    HOME_PAGE_URL: Joi.string(),
    DATABASE_URL: Joi.string(),
    TOKEN_SECRET: Joi.string(),
    SESSION_TTL_SECONDS: Joi.number().integer().min(60),
    REFRESH_TTL_SECONDS: Joi.number().integer().min(0),
    ADMIN_ACCOUNT_IDS: Joi.string().allow(''),
    HAS_SSM_PARAMS: Joi.boolean().required(),
    MCP_URL: Joi.string().uri({ scheme: ['http', 'https'] }),
  })
  .unknown()

export async function initBaseConfig(): Promise<BaseConfigContext> {
  const { value: envVars, error } = envVarsSchema.prefs({ errors: { label: 'key' } }).validate(process.env)

  if (error) {
    throw new Error(`Config validation error: ${error.message}`)
  }

  const hasSsmParams = envVars.HAS_SSM_PARAMS
  const env = envVars.NODE_ENV
  const region = envVars.AWS_REGION
  const prefix = `/${envVars.PROJECT_NAME}-${env}`
  const runningOnLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME // AWS Lambda function name is set in the Lambda environment.

  const ssmParams = hasSsmParams ? await loadSsmParams(region, prefix) : ({} as Record<string, string>)

  const config: ConfigBase = {
    secrets: loadProjectSecrets(ssmParams[SSM_PARAM_SECRETS]),
    port: +envVars.PORT || 3000,
    env,
    region,
    ssmParams,
    runningOnLambda,
    trustProxyHops: envVars.TRUST_PROXY_HOPS === undefined ? 1 : +envVars.TRUST_PROXY_HOPS,
    projectName: envVars.PROJECT_NAME,
    // Single public domain for web/api/ws routed by CloudFront (e.g. https://app.example.com).
    // Backward compatible with the legacy SSM param `home-page-url`.
    homePageUrl: envVars.HOME_PAGE_URL || ssmParams[SSM_PARAM_DOMAIN_NAME] || ssmParams['home-page-url'],
    corsAllowedOrigins: ssmParams[SSM_PARAM_CORS_ALLOWED_ORIGINS],
    mcp: mcpConfig(
      envVars.MCP_URL,
      ssmParams[SSM_PARAM_MCP_DOMAIN_NAME],
      envVars.HOME_PAGE_URL || ssmParams[SSM_PARAM_DOMAIN_NAME] || ssmParams['home-page-url'],
      env
    ),
    apiTextBodySizeLimit: '1mb',
    authTokenSecret: envVars.TOKEN_SECRET || ssmParams[SSM_PARAM_TOKEN_SECRET],
    auth: {
      sessionTtlSeconds:
        Number(envVars.SESSION_TTL_SECONDS) ||
        Number(ssmParams[SSM_PARAM_SESSION_TTL_SECONDS]) ||
        DEFAULT_SESSION_TTL_SECONDS,
      refreshTtlSeconds: firstDefined(
        envVars.REFRESH_TTL_SECONDS,
        ssmParams[SSM_PARAM_REFRESH_TTL_SECONDS],
        DEFAULT_REFRESH_TTL_SECONDS
      ),
      staffAccountIds: String(envVars.ADMIN_ACCOUNT_IDS || ssmParams[SSM_PARAM_ADMIN_ACCOUNT_IDS] || '')
        .split(',')
        .map((s: string) => s.trim())
        .filter(Boolean),
      signUpMode: (envVars.AUTH_SIGN_UP_MODE || ssmParams[SSM_PARAM_AUTH_SIGN_UP_MODE]) === 'open' ? 'open' : 'invite',
      // `none` is how publish writes "no other providers" (an SSM value can't be empty).
      providers: String(envVars.AUTH_PROVIDERS || ssmParams[SSM_PARAM_AUTH_PROVIDERS] || '')
        .split(',')
        .map((s: string) => s.trim())
        .filter((s: string) => s && s !== 'none'),
    },
    serverTimeZone: 0, // GMT+0
    databaseUrl: envVars.DATABASE_URL || '',
    httpRequestTimeout: 10 * 60_000,
    swagger: {
      title: 'API Docs',
      path: '/api-docs',
      explorer: true,
      customCss: '',
    },
    logging: {
      logApiRequest: true,
      logApiResponse: true,
      excludedPaths: ['/health'],
    },
    cloudWatchLogPath: `${prefix}-api:app`,

    security: {
      cspAllowlist: (ssmParams[SSM_PARAM_CSP_ALLOWLIST] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      rateLimits: {
        // RFC 0062 §5 — per-route-class limits: auth routes tight (brute-force surface),
        // public moderate, authed generous (a signed-in user is already accountable, and is
        // counted per account rather than per IP — `authedRateLimitKey`).
        auth: { windowMs: 15 * 60_000, max: 20 },
        public: { windowMs: 15 * 60_000, max: 300 },
        authed: { windowMs: 15 * 60_000, max: 1000 },
        // RFC 0153 — AI clients sign in and refresh for many people from a few addresses.
        oauth: { windowMs: 15 * 60_000, max: 3000 },
      },
    },

    files: {
      // Provisioned storage is used only when the module that writes these params has actually
      // run for this environment; anything else — Build sandbox, a local checkout, an env the
      // service was never enabled in — falls back to the local transport (RFC 0073 §5.3).
      mode: ssmParams[SSM_PARAM_FILES_MODE] === 's3' && ssmParams[SSM_PARAM_FILES_BUCKET] ? 's3' : 'local',
      provisionedEnv: hasSsmParams,
      appKey: envVars.APP_KEY || envVars.PROJECT_NAME,
      bucket: ssmParams[SSM_PARAM_FILES_BUCKET] || '',
      publicBaseUrl: (ssmParams[SSM_PARAM_FILES_PUBLIC_BASE] || '').replace(/\/$/, ''),
      maxSizeMb: Number(ssmParams[SSM_PARAM_FILES_MAX_SIZE_MB]) || 25,
      quotaGb: Number(ssmParams[SSM_PARAM_FILES_QUOTA_GB]) || 10,
      allowedContentTypes: ssmParams[SSM_PARAM_FILES_ALLOWED_CONTENT_TYPES] || FILES_DEFAULT_ALLOWED_CONTENT_TYPES,
      localDir: envVars.FILES_LOCAL_DIR || path.join(process.cwd(), '.files'),
      urlTtlSeconds: 15 * 60,
    },

    push: pushConfig(envVars, ssmParams),

    sapilon: sapilonConfig(envVars, ssmParams),

    studio: {
      publicKeys: parsePublicKeys(envVars.STUDIO_PUBLIC_KEYS || ssmParams[SSM_PARAM_STUDIO_PUBLIC_KEYS]),
      audience: envVars.STUDIO_AUDIENCE || `${envVars.PROJECT_NAME}:${env}`,
    },

    oidc: null,
  }

  // TODO: `sslmode=no-verify` encrypts but skips certificate verification — switch to
  // `verify-full` with the RDS CA bundle once it's baked into the deploy artifacts.
  if (!envVars.DATABASE_URL && ssmParams[SSM_PARAM_DB_HOST]) {
    // Credentials are percent-encoded: a generated password may hold `@`, `:`, `/` or `#`, which
    // would otherwise split the URL in the wrong place (pg decodes them back).
    const user = encodeURIComponent(ssmParams[SSM_PARAM_DB_USER])
    const pass = encodeURIComponent(ssmParams[SSM_PARAM_DB_PASS])
    config.databaseUrl = `postgresql://${user}:${pass}@${ssmParams[SSM_PARAM_DB_HOST]}:${
      ssmParams[SSM_PARAM_DB_PORT]
    }/${ssmParams[SSM_PARAM_DB_NAME]}?sslmode=no-verify`
  }

  if (ssmParams[SSM_PARAM__OIDC_ISSUER]) {
    config.oidc = await initOidcConfig(ssmParams, config.homePageUrl)
  }

  return {
    config,
    envVars,
    ssmParams,
    prefix,
  }
}

/** `{ [kid]: pem }` from JSON; anything else (unset, malformed, wrong shape) is no keys. */
function parsePublicKeys(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, pem]) => typeof pem === 'string')) as Record<
      string,
      string
    >
  } catch {
    return {}
  }
}

function sapilonConfig(envVars: EnvVars, ssmParams: Record<string, string>): ConfigBase['sapilon'] {
  // `AI_SERVICE_KEY` (RFC 0049's name for the same key) stays readable for one release.
  const key = envVars.SAPILON_KEY || ssmParams[SSM_PARAM_SAPILON_KEY] || envVars.AI_SERVICE_KEY || ''
  // RFC 0155 task 6 — no compiled-in host: the key and the origin arrive together, so a server that
  // has one without the other is misconfigured and reports itself unconfigured rather than guessing.
  const apiUrl = trimTrailing(envVars.SAPILON_API_URL || ssmParams[SSM_PARAM_SAPILON_API_URL] || '', '/')
  return { isConfigured: Boolean(key && apiUrl), key, apiUrl }
}

function pushConfig(envVars: EnvVars, ssmParams: Record<string, string>): ConfigBase['push'] {
  const publicKey = envVars.VAPID_PUBLIC_KEY || ssmParams[SSM_PARAM_VAPID_PUBLIC_KEY] || ''
  const privateKey = envVars.VAPID_PRIVATE_KEY || ssmParams[SSM_PARAM_VAPID_PRIVATE_KEY] || ''
  // Push services (Apple's especially) refuse an http: or localhost subject.
  const homePageUrl: string = envVars.HOME_PAGE_URL || ssmParams[SSM_PARAM_DOMAIN_NAME] || ''
  const siteUrl = homePageUrl.startsWith('https://') && !homePageUrl.includes('localhost') ? homePageUrl : ''
  // Push services require a real contact. With none configured, push stays off rather than
  // naming someone else's address as this deployment's contact (RFC 0155 task 6: the template names
  // no provider, and this file is snapshotted into it).
  const subject = envVars.VAPID_SUBJECT || siteUrl
  return {
    isConfigured: Boolean(publicKey && privateKey && subject),
    publicKey,
    privateKey,
    subject,
  }
}

/** The first value that parses as a non-negative integer — unlike `||`, a configured `0` counts. */
function firstDefined(...values: (string | number | undefined)[]): number {
  for (const value of values) {
    if (value === undefined || value === '') continue
    const n = Number(value)
    if (Number.isInteger(n) && n >= 0) return n
  }
  return 0
}

/** RFC 0153 §11.1 — the server's MCP address and issuer. Exported for tests. */
export function mcpConfig(
  envUrl: string | undefined,
  mcpDomainName: string | undefined,
  homePageUrl: string | undefined,
  env: string
): ConfigBase['mcp'] {
  const fromHome = () => {
    try {
      return homePageUrl ? `${new URL(homePageUrl).origin}/mcp` : ''
    } catch {
      return ''
    }
  }
  const url = envUrl || (mcpDomainName ? `https://${mcpDomainName}/mcp` : fromHome())
  let issuer = ''
  try {
    issuer = url ? new URL(url).origin : ''
  } catch {
    issuer = ''
  }
  return { url, issuer, allowLocalDocuments: env === 'dev' || env === 'test' }
}
