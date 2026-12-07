-- Covers moved to a disk volume (COVER_CACHE_DIR, LESE-212): rebuildable
-- bytes stay out of the shared Postgres and its dumps.
DROP TABLE IF EXISTS catalog_cover_cache;
