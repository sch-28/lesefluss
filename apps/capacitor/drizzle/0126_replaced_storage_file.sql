ALTER TABLE `books` ADD `source_size` integer;
--> statement-breakpoint
ALTER TABLE `books` ADD `source_replaced` integer DEFAULT false NOT NULL;
