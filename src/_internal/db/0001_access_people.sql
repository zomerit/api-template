-- RFC 0124 — people, invitations and an audit log for the access model. Platform track: never edit
-- once released; add the next number instead. Idempotent, and it references no app table.
CREATE TABLE IF NOT EXISTS access_invitations (
  id uuid PRIMARY KEY DEFAULT gen_uuid_v7(),
  email text NOT NULL,
  name text,
  role_key text,
  invited_by text NOT NULL,          -- account id, or 'studio:<email>'
  invited_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  accepted_account_id uuid,
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS access_invitations_open_email
  ON access_invitations (lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS access_people (
  account_id uuid PRIMARY KEY,
  suspended_at timestamptz,
  suspended_by text,
  last_sign_in_at timestamptz
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS access_audit (
  id uuid PRIMARY KEY DEFAULT gen_uuid_v7(),
  at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('account', 'studio')),
  actor text NOT NULL,
  action text NOT NULL,
  subject text NOT NULL,
  detail jsonb
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS access_audit_subject ON access_audit (subject, at DESC);
