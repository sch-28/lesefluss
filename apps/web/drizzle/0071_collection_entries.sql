CREATE TABLE "sync_collection_entries" (
	"user_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"title" text NOT NULL,
	"author" text,
	"book_series_name" text,
	"book_series_number" double precision,
	"series_index" double precision,
	"position" double precision,
	"source_sha256" text,
	"linked_book_id" text,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "sync_collection_entries_user_id_entry_id_pk" PRIMARY KEY("user_id","entry_id")
);
