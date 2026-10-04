-- RFC 0112 — the access model's tables. Platform track: Sapilon's runners apply this before the
-- app's own api/db/ migrations and journal it as platform/0000_access.sql. Never edit it once
-- released; add the next number instead. The plugin's tests build their scratch database from it.
CREATE TYPE "public"."AccessSource" AS ENUM('declared', 'app');--> statement-breakpoint
CREATE TABLE "access_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"key" varchar NOT NULL,
	"name" varchar NOT NULL,
	"description" varchar,
	"source" "AccessSource" NOT NULL,
	"created" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "access_roles_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "access_role_members" (
	"role_id" uuid NOT NULL,
	"member_type" varchar NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "access_role_members_role_id_member_type_member_id_pk" PRIMARY KEY("role_id","member_type","member_id")
);
--> statement-breakpoint
CREATE TABLE "access_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"subject_type" varchar NOT NULL,
	"subject_id" uuid NOT NULL,
	"effect" varchar NOT NULL,
	"permission" varchar,
	"action" varchar,
	"resource" varchar,
	"source" "AccessSource" NOT NULL,
	"created" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "access_statements_shape" CHECK ((permission is not null) <> (action is not null and resource is not null)),
	CONSTRAINT "access_statements_effect" CHECK (effect in ('allow', 'deny'))
);
--> statement-breakpoint
ALTER TABLE "access_role_members" ADD CONSTRAINT "access_role_members_role_id_access_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."access_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_role_members_member_idx" ON "access_role_members" USING btree ("member_type","member_id");--> statement-breakpoint
CREATE INDEX "access_statements_subject_idx" ON "access_statements" USING btree ("subject_type","subject_id");
