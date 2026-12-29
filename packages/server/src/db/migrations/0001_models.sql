CREATE TYPE "public"."download_state" AS ENUM('queued', 'running', 'checking', 'failed');--> statement-breakpoint
CREATE TABLE "downloads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"folder" text NOT NULL,
	"files" jsonb NOT NULL,
	"state" "download_state" DEFAULT 'queued' NOT NULL,
	"error" text,
	"received_bytes" bigint DEFAULT 0 NOT NULL,
	"total_bytes" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "missing" boolean DEFAULT false NOT NULL;