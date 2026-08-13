CREATE TYPE "public"."FileStatus" AS ENUM('pending', 'ready');--> statement-breakpoint
CREATE TYPE "public"."FileVisibility" AS ENUM('public', 'private', 'tmp');--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"key" varchar NOT NULL,
	"filename" varchar NOT NULL,
	"content_type" varchar NOT NULL,
	"size_bytes" bigint NOT NULL,
	"visibility" "FileVisibility" NOT NULL,
	"owner_id" uuid,
	"entity_table" varchar,
	"entity_id" uuid,
	"status" "FileStatus" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "files_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_owner_id_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "files_entity_idx" ON "files" USING btree ("entity_table","entity_id");--> statement-breakpoint
CREATE INDEX "files_owner_idx" ON "files" USING btree ("owner_id");