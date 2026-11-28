CREATE TABLE IF NOT EXISTS `collection_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`title` text NOT NULL,
	`author` text,
	`book_series_name` text,
	`book_series_number` real,
	`series_index` real,
	`position` real,
	`source_sha256` text,
	`linked_book_id` text,
	`deleted` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `collection_entries_collection_idx` ON `collection_entries` (`collection_id`);
