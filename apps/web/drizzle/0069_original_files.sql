CREATE TABLE "sync_original_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" bigint NOT NULL,
	"state" text NOT NULL,
	"object_key" text NOT NULL,
	"store_upload_id" text,
	"part_sha256" jsonb,
	"expires_at" timestamp,
	"completing_since" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp,
	CONSTRAINT "sync_original_files_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "sync_original_files_state_check" CHECK ("state" IN ('pending', 'ready')),
	CONSTRAINT "sync_original_files_bytes_check" CHECK ("bytes" > 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "sync_original_files_user_sha256_idx" ON "sync_original_files" USING btree ("user_id","sha256");--> statement-breakpoint
CREATE INDEX "sync_original_files_expires_idx" ON "sync_original_files" USING btree ("expires_at");
