CREATE TABLE "sync_page_marks" (
	"user_id" text NOT NULL,
	"mark_id" text NOT NULL,
	"book_id" text NOT NULL,
	"page" integer NOT NULL,
	"kind" text NOT NULL,
	"color" text NOT NULL,
	"width" text NOT NULL,
	"geom" jsonb NOT NULL,
	"text" text,
	"bytes" integer NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"changed_at" timestamp NOT NULL,
	CONSTRAINT "sync_page_marks_user_id_mark_id_pk" PRIMARY KEY("user_id","mark_id")
);
--> statement-breakpoint
CREATE INDEX "sync_page_marks_changed_idx" ON "sync_page_marks" USING btree ("user_id","changed_at","mark_id");--> statement-breakpoint
CREATE INDEX "sync_page_marks_book_idx" ON "sync_page_marks" USING btree ("user_id","book_id","page");
