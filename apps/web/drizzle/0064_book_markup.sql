ALTER TABLE "sync_books" ADD COLUMN "markup" jsonb;--> statement-breakpoint
ALTER TABLE "sync_books" ADD COLUMN "format_version" integer GENERATED ALWAYS AS (("markup"->>'formatVersion')::integer) STORED;
