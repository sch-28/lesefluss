CREATE TABLE IF NOT EXISTS `original_uploads` (
	`book_id` text PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`part_hashes` text,
	`upload_id` text,
	`next_part` integer DEFAULT 1 NOT NULL,
	`state` text NOT NULL,
	`error` text,
	`updated_at` integer NOT NULL
);
