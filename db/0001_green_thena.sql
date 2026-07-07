CREATE TABLE "email_send_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_uuid_v7() NOT NULL,
	"to" varchar NOT NULL,
	"subject" varchar NOT NULL,
	"transport" varchar NOT NULL,
	"message_id" varchar,
	"sent_at" timestamp DEFAULT now() NOT NULL
);
