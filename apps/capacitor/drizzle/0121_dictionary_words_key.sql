CREATE TABLE `__new_dictionaries` (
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
	`created_at` integer NOT NULL,
	`words_key` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_dictionaries` (`id`, `name`, `source_lang`, `sort_order`, `enabled`, `status`, `word_count`, `bytes`, `ifo_meta`, `files`, `created_at`, `words_key`) SELECT `id`, `name`, `source_lang`, `sort_order`, `enabled`, `status`, `word_count`, `bytes`, `ifo_meta`, `files`, `created_at`, `rowid` FROM `dictionaries`;
--> statement-breakpoint
CREATE TABLE `__new_dictionary_words` (
	`dictionary_key` integer NOT NULL,
	`key` text NOT NULL,
	`word` text,
	`offset` integer NOT NULL,
	`size` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_dictionary_words` (`dictionary_key`, `key`, `word`, `offset`, `size`) SELECT d.`words_key`, w.`key`, w.`word`, w.`offset`, w.`size` FROM `dictionary_words` w JOIN `__new_dictionaries` d ON d.`id` = w.`dictionary_id`;
--> statement-breakpoint
DROP TABLE `dictionary_words`;
--> statement-breakpoint
DROP TABLE `dictionaries`;
--> statement-breakpoint
ALTER TABLE `__new_dictionaries` RENAME TO `dictionaries`;
--> statement-breakpoint
ALTER TABLE `__new_dictionary_words` RENAME TO `dictionary_words`;
--> statement-breakpoint
CREATE UNIQUE INDEX `dictionaries_words_key_unique` ON `dictionaries` (`words_key`);
--> statement-breakpoint
CREATE INDEX `dictionary_words_key_idx` ON `dictionary_words` (`key`,`dictionary_key`);
--> statement-breakpoint
CREATE INDEX `dictionary_words_dictionary_idx` ON `dictionary_words` (`dictionary_key`);
