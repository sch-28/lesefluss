CREATE TABLE IF NOT EXISTS `custom_themes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`mode` text NOT NULL,
	`background` text NOT NULL,
	`foreground` text NOT NULL,
	`surface` text NOT NULL,
	`accent` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
