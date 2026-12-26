ALTER TABLE `settings` ADD `tap_zones` text DEFAULT 'default' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `auto_scroll_speed` integer DEFAULT 20 NOT NULL;
