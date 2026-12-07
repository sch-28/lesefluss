CREATE TABLE IF NOT EXISTS `book_blobs` (
	`book_id` text NOT NULL,
	`sha256` text NOT NULL,
	`mime` text NOT NULL,
	`width` integer DEFAULT 0 NOT NULL,
	`height` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`book_id`, `sha256`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `book_blobs_sha256_idx` ON `book_blobs` (`sha256`);
