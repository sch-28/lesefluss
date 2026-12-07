ALTER TABLE `books` ADD COLUMN `finished_updated_at` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `books` SET `finished_at` = COALESCE(`last_read`, (SELECT MAX(`ended_at`) FROM `reading_sessions` WHERE `reading_sessions`.`book_id` = `books`.`id`), `added_at`) WHERE `finished_at` IS NULL AND `word_count` > 0 AND (CASE `position_unit` WHEN 'page' THEN `word_position` >= `word_count` - 1000 ELSE `word_position` * 100 >= `word_count` * 95 END);
