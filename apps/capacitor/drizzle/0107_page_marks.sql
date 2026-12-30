CREATE TABLE IF NOT EXISTS `page_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`page` integer NOT NULL,
	`kind` text NOT NULL,
	`color` text NOT NULL,
	`width` text NOT NULL,
	`geom` text NOT NULL,
	`text` text,
	`deleted` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `page_marks_book_page_idx` ON `page_marks` (`book_id`, `page`);
