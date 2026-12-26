ALTER TABLE `books` ADD `custom_cover` text;--> statement-breakpoint
ALTER TABLE `books` ADD `custom_cover_updated_at` integer DEFAULT 0 NOT NULL;
