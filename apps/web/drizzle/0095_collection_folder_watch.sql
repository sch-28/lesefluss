ALTER TABLE "sync_collections" ADD COLUMN "source_connector_id" text;--> statement-breakpoint
ALTER TABLE "sync_collections" ADD COLUMN "source_path" text;--> statement-breakpoint
ALTER TABLE "sync_collections" ADD COLUMN "watched" boolean DEFAULT false NOT NULL;
