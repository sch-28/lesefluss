CREATE TABLE `device_book_revisions` (`id` text PRIMARY KEY NOT NULL, `device_id` text NOT NULL, `book_id` text NOT NULL, `content_rev` integer NOT NULL, `word_index` text, `maps` text DEFAULT '[]' NOT NULL);
--> statement-breakpoint
CREATE INDEX `device_book_revisions_book_idx` ON `device_book_revisions` (`book_id`);
--> statement-breakpoint
INSERT INTO `device_book_revisions` (`id`, `device_id`, `book_id`, `content_rev`) SELECT `devices`.`id` || ' ' || `books`.`id`, `devices`.`id`, `books`.`id`, `books`.`content_rev` FROM `books`, `devices` WHERE `books`.`is_active` = 1 AND `books`.`deleted` = 0 AND (`devices`.`descriptor_id` IS NULL OR `devices`.`descriptor_id` = 'lesefluss-single-book-v1');
