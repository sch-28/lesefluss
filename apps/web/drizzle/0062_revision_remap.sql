ALTER TABLE "sync_highlights" ADD COLUMN "anchor_snapped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_bookmarks" ADD COLUMN "anchor_snapped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "buddy_read" ADD COLUMN "content_rev" integer DEFAULT 1 NOT NULL;
