export const FORMAT_DATE = 'yyyy-MM-dd'
export const ENVIRONMENT_DEVELOPMENT = 'dev'
export const ORIGIN_HEADER_VALUE = 'api'
export const OIDC_AUTH_TIME_TOLERANCE = 5 // seconds
/** How long a call to the OIDC provider may take; openid-client's own 3.5 s default times out Cognito. */
export const OIDC_HTTP_TIMEOUT_MS = 10_000
export const WEB_LOGIN_CALLBACK_PATH = 'login-callback'
export const API_LOGIN_CALLBACK_PATH = 'api/auth/callback'
/** How long a sign-in lasts before the bearer token expires and the user signs in again. */
export const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60
/**
 * How long a sign-in can be refreshed without the user signing in again (RFC 0103) — the refresh
 * cookie's lifetime. Matches the user pools' `refreshTokenValidity` (30 days); Cognito is the real limit.
 */
export const DEFAULT_REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60
/** The `HttpOnly` cookie carrying the sealed identity-provider refresh token (RFC 0103 §5.1). */
export const REFRESH_COOKIE_NAME = 'session_refresh'
/** Sent only to the auth routes — codegen serves every spec path under `/api`. */
export const REFRESH_COOKIE_PATH = '/api/auth'

// General SSM parameters
export const SSM_PARAM_DOMAIN_NAME = 'domain-name'
/** RFC 0153 §11.3 — the AI connectors address, written by the Domains page's attach job. */
export const SSM_PARAM_MCP_DOMAIN_NAME = 'mcp-domain-name'
export const SSM_PARAM_CORS_ALLOWED_ORIGINS = 'cors-allowed-origins'
export const SSM_PARAM_DATABASE_URL = 'database-url'
export const SSM_PARAM_TOKEN_SECRET = 'token-secret'
export const SSM_PARAM_SESSION_TTL_SECONDS = 'session-ttl-seconds'
export const SSM_PARAM_REFRESH_TTL_SECONDS = 'refresh-ttl-seconds'
// Comma-separated account ids that hold the `staff` role (routes marked `x-roles: [staff]`).
export const SSM_PARAM_ADMIN_ACCOUNT_IDS = 'admin-account-ids'
// RFC 0135 §5.1 — what the iOS app's sign-in screen offers: `open` or `invite`, and the other
// providers (comma-separated Cognito provider names). Written by publish from the Authentication page.
export const SSM_PARAM_AUTH_SIGN_UP_MODE = 'auth-sign-up-mode'
export const SSM_PARAM_AUTH_PROVIDERS = 'auth-providers'
// RFC 0062 §5 — comma-separated extra CSP sources a pack/integration needs (0052 seam).
export const SSM_PARAM_CSP_ALLOWLIST = 'csp-allowlist'

// File service SSM parameters (RFC 0073 §4.1) — written by the `setup-files` infra module
// when the File service is enabled for an environment. Absent everywhere else, which is what
// puts the plugin on its local transport (RFC 0073 §5.3).
export const SSM_PARAM_FILES_MODE = 'files-mode'
export const SSM_PARAM_FILES_BUCKET = 'files-bucket'
export const SSM_PARAM_FILES_PUBLIC_BASE = 'files-public-base'
export const SSM_PARAM_FILES_MAX_SIZE_MB = 'files-max-size-mb'
export const SSM_PARAM_FILES_QUOTA_GB = 'files-quota-gb'
export const SSM_PARAM_FILES_ALLOWED_CONTENT_TYPES = 'files-allowed-content-types'

// Notifications service (RFC 0107 §7) — the Web Push (VAPID) key pair, written once per environment
// by `setup-ssm-parameter-store` and never replaced: a new key strands every device's subscription.
export const SSM_PARAM_VAPID_PUBLIC_KEY = 'vapid-public-key'
export const SSM_PARAM_VAPID_PRIVATE_KEY = 'vapid-private-key'
// RFC 0111 §7.1 — the Zomerit key the app calls Zomerit's gateways with (AI, integrations). Written at publish.
export const SSM_PARAM_SAPILON_KEY = 'sapilon-key'
/**
 * RFC 0155 task 6 — the origin of the hosted provider's api, written at publish beside the key. The
 * template names no provider of its own, so without this parameter (and without `SAPILON_API_URL`)
 * the ai, search and integrations features stay off rather than calling a host compiled in here.
 */
export const SSM_PARAM_SAPILON_API_URL = 'sapilon-api-url'
/** RFC 0124 §6.2 — Zomerit's Studio signing keys (public halves), JSON `{ [kid]: pem }`. */
export const SSM_PARAM_STUDIO_PUBLIC_KEYS = 'studio-public-keys'
/** RFC 0124 §9 — the app's own Cognito pool, for the people operations' IAM and API calls. */
export const SSM_PARAM_USER_POOL_ARN = 'user-pool-arn'
// RFC 0114 §7.1 — one JSON SecureString (name → value) of the project's own secrets, written at apply/publish.
export const SSM_PARAM_SECRETS = 'secrets'

export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,62}$/
export const SECRET_LIMITS = { perProject: 50, valueBytes: 4096, envBytes: 8000 } as const

/** Every variable the platform sets or reads (RFC 0114 §5.2). Keep in step with `EnvVars` in `_internal/config`. */
export const RESERVED_SECRET_NAMES = [
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'PWD',
  'TZ',
  'LANG',
  'CI',
  'PORT',
  'PROJECT_NAME',
  'HAS_SSM_PARAMS',
  'DATABASE_URL',
  'STUDIO_PUBLIC_KEYS',
  'STUDIO_AUDIENCE',
  'MCP_URL',
  'TOKEN_SECRET',
  'HOME_PAGE_URL',
  'TRUST_PROXY_HOPS',
  'API_ROUTE_PREFIX',
  'SESSION_TTL_SECONDS',
  'REFRESH_TTL_SECONDS',
  'ADMIN_ACCOUNT_IDS',
  'APP_KEY',
  'FILES_LOCAL_DIR',
  'TEST_BASE_URL',
  'AI_SERVICE_URL',
  'AI_SERVICE_KEY',
  'RESTARTED_AT',
  'SECRETS_APPLIED_AT',
] as const
export const RESERVED_SECRET_PREFIXES = [
  'AWS_',
  'SAPILON_',
  'SANDBOX_',
  'ANTHROPIC_',
  'NODE_',
  'NPM_',
  'VAPID_',
  'LAMBDA_',
  'ECS_',
  'VITE_',
] as const

/** Permissive-with-blocklist (RFC 0073 §6): everything except executables. */
export const FILES_DEFAULT_ALLOWED_CONTENT_TYPES =
  '*,!application/x-msdownload,!application/x-msdos-program,!application/x-sh,!application/x-executable'

// Database SSM parameters
export const SSM_PARAM_DB_USER = 'db-user'
export const SSM_PARAM_DB_HOST = 'db-host'
export const SSM_PARAM_DB_PORT = 'db-port'
export const SSM_PARAM_DB_NAME = 'db-name'
export const SSM_PARAM_DB_PASS = 'db-pass'

// OIDC SSM parameters
export const SSM_PARAM__OIDC_ISSUER = 'oidc-issuer'
export const SSM_PARAM__OIDC_CLIENT_ID = 'oidc-client-id'
export const SSM_PARAM__OIDC_CLIENT_SECRET = 'oidc-client-secret'
export const SSM_PARAM__OIDC_SCOPES = 'oidc-scopes'
