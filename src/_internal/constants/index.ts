export const FORMAT_DATE = 'yyyy-MM-dd'
export const ENVIRONMENT_DEVELOPMENT = 'dev'
export const ORIGIN_HEADER_VALUE = 'api'
export const OIDC_AUTH_TIME_TOLERANCE = 5 // seconds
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
export const SSM_PARAM_CORS_ALLOWED_ORIGINS = 'cors-allowed-origins'
export const SSM_PARAM_DATABASE_URL = 'database-url'
export const SSM_PARAM_TOKEN_SECRET = 'token-secret'
export const SSM_PARAM_SESSION_TTL_SECONDS = 'session-ttl-seconds'
export const SSM_PARAM_REFRESH_TTL_SECONDS = 'refresh-ttl-seconds'
// Comma-separated account ids that hold the `staff` role (routes marked `x-roles: [staff]`).
export const SSM_PARAM_ADMIN_ACCOUNT_IDS = 'admin-account-ids'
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
// RFC 0111 §7.1 — the Sapilon key the app calls Sapilon's gateways with (AI, integrations). Written at publish.
export const SSM_PARAM_SAPILON_KEY = 'sapilon-key'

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
