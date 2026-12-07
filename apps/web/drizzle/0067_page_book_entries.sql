ALTER TABLE "sync_books" ADD COLUMN "position_unit" text DEFAULT 'word' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_books" ADD CONSTRAINT "sync_books_position_unit_check" CHECK ("position_unit" IN ('word', 'page'));--> statement-breakpoint
ALTER TABLE "sync_books" ADD COLUMN "source_sha256" text;--> statement-breakpoint
ALTER TABLE "sync_books" ADD COLUMN "original_format" text;--> statement-breakpoint
ALTER TABLE "sync_books" ADD COLUMN "page_options" jsonb;--> statement-breakpoint
ALTER TABLE "sync_books" ADD COLUMN "page_options_updated_at" timestamp;
