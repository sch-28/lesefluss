ALTER TABLE `collections` ADD COLUMN `source_connector_id` text;
--> statement-breakpoint
ALTER TABLE `collections` ADD COLUMN `source_path` text;
--> statement-breakpoint
ALTER TABLE `collections` ADD COLUMN `watched` integer DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE `dropped_sources` (
	`connector_id` text NOT NULL,
	`source_path` text NOT NULL,
	PRIMARY KEY(`connector_id`, `source_path`)
);
