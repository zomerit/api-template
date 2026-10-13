-- RFC 0126 — Quick help: which tours each person has seen. Platform track: never edit once
-- released; add the next number instead. Idempotent, and it references no app table.
CREATE TABLE IF NOT EXISTS tour_progress (
  id uuid PRIMARY KEY DEFAULT gen_uuid_v7(),
  account_id uuid NOT NULL,
  tour_id varchar(64) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL CONSTRAINT tour_progress_status_check CHECK (status IN ('started', 'completed', 'skipped', 'declined')),
  step varchar(64),
  variant varchar(8) NOT NULL CONSTRAINT tour_progress_variant_check CHECK (variant IN ('desktop', 'mobile')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS tour_progress_account_tour ON tour_progress (account_id, tour_id);
