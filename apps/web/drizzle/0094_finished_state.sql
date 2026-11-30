ALTER TABLE "sync_books" ADD COLUMN "finished_updated_at" timestamp;--> statement-breakpoint
UPDATE "sync_books" SET "finished_at" = "updated_at" WHERE "finished_at" IS NULL AND "word_count" > 0 AND (CASE WHEN "position_unit" = 'page' THEN "word_position" >= "word_count" - 1000 ELSE "word_position" * 100 >= "word_count" * 95 END);
