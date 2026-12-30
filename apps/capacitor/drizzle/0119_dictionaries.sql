CREATE TABLE `dictionaries` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`source_lang` text,
	`sort_order` integer NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'importing' NOT NULL,
	`word_count` integer NOT NULL,
	`bytes` integer NOT NULL,
	`ifo_meta` text NOT NULL,
	`files` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `dictionary_words` (
	`dictionary_id` text NOT NULL,
	`key` text NOT NULL,
	`word` text,
	`offset` integer NOT NULL,
	`size` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `dictionary_words_key_idx` ON `dictionary_words` (`key`,`dictionary_id`);
--> statement-breakpoint
CREATE INDEX `dictionary_words_dictionary_idx` ON `dictionary_words` (`dictionary_id`);