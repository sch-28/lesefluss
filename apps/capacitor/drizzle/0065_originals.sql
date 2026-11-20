ALTER TABLE `books` ADD COLUMN `original_sha256` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `original_format` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `importer_version` integer;
