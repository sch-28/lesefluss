ALTER TABLE `books` ADD COLUMN `series_volume` text;
--> statement-breakpoint
ALTER TABLE `collection_entries` ADD COLUMN `book_series_volume` text;
