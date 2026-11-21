ALTER TABLE `books` ADD COLUMN `upgrade_importer_version` integer;
--> statement-breakpoint
UPDATE `books` SET `upgrade_importer_version` = `importer_version` WHERE `importer_version` IS NOT NULL;
