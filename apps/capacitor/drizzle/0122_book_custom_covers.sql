CREATE TABLE `book_custom_covers` (
	`book_id` text PRIMARY KEY NOT NULL,
	`image` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `book_custom_covers` (`book_id`, `image`) SELECT `id`, `custom_cover` FROM `books` WHERE `custom_cover` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `books` DROP COLUMN `custom_cover`;
