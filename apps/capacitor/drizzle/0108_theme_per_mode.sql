ALTER TABLE `settings` ADD `theme_light` text DEFAULT 'light' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `theme_dark` text DEFAULT 'dark' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD `theme_manual` text DEFAULT 'dark' NOT NULL;
--> statement-breakpoint
UPDATE `settings` SET
	`theme_light` = CASE WHEN `theme_mode` <> 'system' AND `reader_theme` = 'sepia' THEN 'sepia' ELSE 'light' END,
	`theme_dark` = CASE WHEN `theme_mode` <> 'system' AND `reader_theme` = 'high-contrast' THEN 'high-contrast' ELSE 'dark' END,
	`theme_manual` = CASE WHEN `reader_theme` IN ('light', 'sepia') THEN 'light' ELSE 'dark' END;
