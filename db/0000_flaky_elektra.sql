-- Time-ordered UUID v7 generator used as the default for every primary key.
-- Created here so the `DEFAULT gen_uuid_v7()` column default below resolves.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.gen_uuid_v7()
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
    unix_ts_ms BYTEA;
    uuid_bytes BYTEA;
BEGIN
    unix_ts_ms := substring(
        int8send(
            floor(extract(epoch FROM clock_timestamp()) * 1000)::BIGINT
        )
        FROM 3
    );

    uuid_bytes := uuid_send(gen_random_uuid());

    uuid_bytes := overlay(
        uuid_bytes PLACING unix_ts_ms
        FROM 1 FOR 6
    );

    uuid_bytes := set_byte(
        uuid_bytes,
        6,
        (B'0111' || get_byte(uuid_bytes, 6)::bit(4))::bit(8)::int
    );

    RETURN encode(uuid_bytes, 'hex')::uuid;
END;
$$;
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"created" timestamp,
	"email" varchar,
	"first_name" varchar,
	"last_name" varchar,
	"mobile" varchar,
	CONSTRAINT "unique_email" UNIQUE("email")
);
