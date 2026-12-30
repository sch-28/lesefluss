ALTER TABLE `settings` ADD `reader_hyphenation` integer;--> statement-breakpoint
ALTER TABLE `settings` ADD `reader_custom_font` text;--> statement-breakpoint
CREATE TABLE `custom_fonts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`format` text NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL
);
