-- RFC 0153 §12 — AI connectors: the OAuth authorization server's and the MCP endpoint's tables.
-- Service track: applied only while `src/services.json` lists `mcp`. Never edit once released; add
-- the next number instead. Idempotent, and it references no app table (an account is an id).
CREATE TABLE IF NOT EXISTS "oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"client_id" text NOT NULL,
	"source" text NOT NULL CHECK ("source" IN ('document', 'registered')),
	"name" text NOT NULL,
	"client_uri" text,
	"redirect_uris" text[] NOT NULL,
	"application_type" text DEFAULT 'web' NOT NULL CHECK ("application_type" IN ('web', 'native')),
	"document_fetched_at" timestamp with time zone,
	"document_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "oauth_clients_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"state" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"account_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"scopes" text[] NOT NULL,
	"principal" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_grants_live" ON "oauth_grants" ("account_id", "client_id") WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"request_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL REFERENCES "oauth_grants"("id") ON DELETE CASCADE,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"resource" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "oauth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"token_hash" text NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('access', 'refresh', 'personal')),
	"grant_id" uuid REFERENCES "oauth_grants"("id") ON DELETE CASCADE,
	"account_id" uuid NOT NULL,
	"name" text,
	"principal" jsonb,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"family_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "oauth_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_tokens_account_idx" ON "oauth_tokens" ("account_id", "kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_tokens_grant_idx" ON "oauth_tokens" ("grant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_rate_counts" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "mcp_rate_counts_key_window_start_pk" PRIMARY KEY("key","window_start")
);
