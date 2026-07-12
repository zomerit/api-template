export const FORMAT_DATE = 'yyyy-MM-dd'
export const ENVIRONMENT_DEVELOPMENT = 'dev'
export const ORIGIN_HEADER_VALUE = 'api'
export const OIDC_AUTH_TIME_TOLERANCE = 5 // seconds
export const WEB_LOGIN_CALLBACK_PATH = 'login-callback'
export const API_LOGIN_CALLBACK_PATH = 'api/auth/callback'

// General SSM parameters
export const SSM_PARAM_DOMAIN_NAME = 'domain-name'
export const SSM_PARAM_CORS_ALLOWED_ORIGINS = 'cors-allowed-origins'
export const SSM_PARAM_DATABASE_URL = 'database-url'
export const SSM_PARAM_TOKEN_SECRET = 'token-secret'
// RFC 0062 §5 — comma-separated extra CSP sources a pack/integration needs (0052 seam).
export const SSM_PARAM_CSP_ALLOWLIST = 'csp-allowlist'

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
