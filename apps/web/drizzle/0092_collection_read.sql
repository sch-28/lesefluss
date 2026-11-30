ALTER TABLE "social_collection_share" ADD COLUMN "read_together_by" text;--> statement-breakpoint
ALTER TABLE "social_collection_share" ADD COLUMN "read_together_at" timestamp;--> statement-breakpoint
ALTER TABLE "social_collection_share" ADD COLUMN "applied_list" jsonb;--> statement-breakpoint
CREATE TABLE "social_collection_read_entry" (
	"buddy_read_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"match_key" text NOT NULL,
	"started_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "social_collection_read_entry_share_id_buddy_read_id_pk" PRIMARY KEY("share_id","buddy_read_id")
);
--> statement-breakpoint
ALTER TABLE "social_collection_read_entry" ADD CONSTRAINT "social_collection_read_entry_buddy_read_id_buddy_read_id_fk" FOREIGN KEY ("buddy_read_id") REFERENCES "public"."buddy_read"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_collection_read_entry" ADD CONSTRAINT "social_collection_read_entry_share_id_social_collection_share_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."social_collection_share"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_collection_read_entry_read_idx" ON "social_collection_read_entry" USING btree ("buddy_read_id");
--> statement-breakpoint
-- Shares accepted before this migration: the copy holds the current list exactly when it applied this version.
UPDATE "social_collection_share" SET "applied_list" = jsonb_build_object('version', "version", 'entries', "entries") WHERE "status" = 'accepted' AND "applied_version" = "version" AND "entries" IS NOT NULL;
