ALTER TABLE `settings` ADD `dictionary_order` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `wiktionary_enabled` integer DEFAULT true NOT NULL;
