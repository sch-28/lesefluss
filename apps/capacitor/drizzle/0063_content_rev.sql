ALTER TABLE `books` ADD COLUMN `content_rev` integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `content_hash` text;
