CREATE TABLE IF NOT EXISTS `saved_mixes` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`mix` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
