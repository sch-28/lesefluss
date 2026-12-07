-- Server-side copy of each book's upstream cover, so covers survive an
-- upstream outage. One row per book; `cover_url` is the URL the bytes came
-- from, so a book whose cover_url changes is fetched again.
CREATE TABLE IF NOT EXISTS catalog_cover_cache (
	book_id text PRIMARY KEY REFERENCES catalog_books(id) ON DELETE CASCADE,
	cover_url text NOT NULL,
	content_type text NOT NULL,
	bytes bytea NOT NULL,
	byte_size integer NOT NULL,
	fetched_at timestamptz NOT NULL DEFAULT now()
);
