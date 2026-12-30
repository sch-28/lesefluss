-- 0108 kept plain Light and Dark for a system-mode device, where the server's 0098 copied
-- reader_theme into theme_light/theme_dark. One stamp up, the device's picks win the next push.
UPDATE `settings` SET `updated_at` = `updated_at` + 1
WHERE `theme_mode` = 'system'
	AND `reader_theme` IN ('sepia', 'high-contrast')
	AND `theme_light` = 'light'
	AND `theme_dark` = 'dark';
