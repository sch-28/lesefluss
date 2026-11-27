ALTER TABLE `books` ADD COLUMN `position_unit` text DEFAULT 'word' NOT NULL;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `source_sha256` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `page_options` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `page_options_updated_at` integer DEFAULT 0 NOT NULL;
