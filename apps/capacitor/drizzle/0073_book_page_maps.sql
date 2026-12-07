CREATE TABLE IF NOT EXISTS `book_page_maps` (
	`book_id` text PRIMARY KEY NOT NULL,
	`source_sha256` text NOT NULL,
	`content_rev` integer NOT NULL,
	`tokenizer_version` integer NOT NULL,
	`starts` text NOT NULL,
	`page_status` text NOT NULL,
	`built_at` integer NOT NULL
);
