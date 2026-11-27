UPDATE `books` SET `source_sha256` = `original_sha256` WHERE `source_sha256` IS NULL AND `original_sha256` IS NOT NULL;
