ALTER TABLE `settings` ADD `theme_mode` text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_keep_screen_on` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_orientation` text DEFAULT 'auto' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_fullscreen` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_system_brightness` integer DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_brightness` integer DEFAULT 50 NOT NULL;
