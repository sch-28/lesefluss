CREATE TABLE "sync_blobs" (
	"sha256" text PRIMARY KEY NOT NULL,
	"bytes" integer NOT NULL,
	"mime" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"unreferenced_since" timestamp,
	CONSTRAINT "sync_blobs_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE TABLE "sync_blob_holders" (
	"user_id" text NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sync_blob_holders_user_id_sha256_pk" PRIMARY KEY("user_id","sha256")
);--> statement-breakpoint
CREATE TABLE "sync_blob_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"mime" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"closed_at" timestamp
);--> statement-breakpoint
ALTER TABLE "sync_blob_holders" ADD CONSTRAINT "sync_blob_holders_sha256_sync_blobs_sha256_fk" FOREIGN KEY ("sha256") REFERENCES "public"."sync_blobs"("sha256") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_blob_holders_sha256_idx" ON "sync_blob_holders" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "sync_blob_uploads_user_idx" ON "sync_blob_uploads" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sync_blob_uploads_created_idx" ON "sync_blob_uploads" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sync_books_image_keys_idx" ON "sync_books" USING gin ((jsonb_path_query_array("markup", '$.imageAnchors[*].image')));
