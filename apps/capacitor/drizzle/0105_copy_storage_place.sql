ALTER TABLE `books` ADD COLUMN `copy_connector_id` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `copy_path` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `copy_owner_id` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `copy_connector_label` text;
--> statement-breakpoint
ALTER TABLE `books` ADD COLUMN `copy_place_withheld` integer DEFAULT false NOT NULL;
