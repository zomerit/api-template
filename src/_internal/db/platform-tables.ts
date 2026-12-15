// The tables the platform creates in every project database (RFC 0127 Q4): the core track's and
// every service's, listed so the app's drizzle config can exclude them (`tablesFilter`) and
// `db:pull` never copies them into the app's `schema.ts`. `platform-tables.test.ts` fails when this
// list and the platform SQL disagree — update both together.
export const PLATFORM_TABLES = [
  'access_roles',
  'access_role_members',
  'access_statements',
  'access_invitations',
  'access_people',
  'access_audit',
  'tour_progress',
  // services
  'files', // files
  'notification_deliveries', // notifications
  'notification_devices', // notifications
  'email_messages', // email
  'email_suppressions', // email
  'job_runs', // jobs
  'job_schedules', // jobs
  'search_documents', // search
  'search_chunks', // search
  'oauth_clients', // mcp
  'oauth_requests', // mcp
  'oauth_grants', // mcp
  'oauth_codes', // mcp
  'oauth_tokens', // mcp
  'mcp_rate_counts', // mcp
  'sapilon_migrations',
] as const
