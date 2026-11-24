ALTER TABLE "sync_books" ADD COLUMN "markup_bytes" integer;--> statement-breakpoint
CREATE FUNCTION "sync_books_markup_bytes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	NEW."markup_bytes" := octet_length(NEW."markup"::text);
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "sync_books_markup_bytes" BEFORE INSERT OR UPDATE OF "markup" ON "sync_books"
	FOR EACH ROW EXECUTE FUNCTION "sync_books_markup_bytes"();
