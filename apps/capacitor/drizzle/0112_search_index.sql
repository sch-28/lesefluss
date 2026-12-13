CREATE TABLE `book_text_chunks` (
	`id` integer PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`start_char` integer NOT NULL,
	`length` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `book_text_chunks_book_idx` ON `book_text_chunks` (`book_id`);
--> statement-breakpoint
CREATE TABLE `search_index_state` (
	`book_id` text PRIMARY KEY NOT NULL,
	`content_sig` text NOT NULL,
	`indexed_at` integer NOT NULL
);
