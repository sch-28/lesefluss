ALTER TABLE `settings` ADD `reader_columns` text DEFAULT 'auto' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_text_width` text DEFAULT 'medium' NOT NULL;
