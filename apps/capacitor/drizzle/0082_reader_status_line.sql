ALTER TABLE `settings` ADD `reader_status_line` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_status_items` text DEFAULT 'page,percent,chapterLeft,clock' NOT NULL;
