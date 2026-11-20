ALTER TABLE "sync_books" ADD COLUMN "text_rev" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE "sync_books" SET "text_rev" = "content_rev" WHERE "content_rev" > 1;
