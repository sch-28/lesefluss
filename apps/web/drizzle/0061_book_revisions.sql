ALTER TABLE "sync_books" ADD COLUMN "content_rev" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE TABLE "sync_book_revisions" (
	"origin_user_id" text NOT NULL,
	"origin_book_id" text NOT NULL,
	"rev" integer NOT NULL,
	"from_rev" integer NOT NULL,
	"runs" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sync_book_revisions_origin_user_id_origin_book_id_rev_pk" PRIMARY KEY("origin_user_id","origin_book_id","rev")
);
