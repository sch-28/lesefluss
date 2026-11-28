ALTER TABLE "sync_books" ADD COLUMN "series_volume" text;
--> statement-breakpoint
ALTER TABLE "sync_collection_entries" ADD COLUMN "book_series_volume" text;
