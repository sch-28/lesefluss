ALTER TABLE `settings` ADD `theme_schedule_from` text DEFAULT '21:00' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `theme_schedule_to` text DEFAULT '07:00' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `theme_kept` text DEFAULT '' NOT NULL;
