CREATE TABLE "social_collection_share" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_id" text NOT NULL,
	"recipient_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"match_key" text,
	"entries" jsonb,
	"entry_count" integer DEFAULT 0 NOT NULL,
	"applied_version" integer,
	"copy_collection_id" text,
	"former_copy_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "social_collection_share" ADD CONSTRAINT "social_collection_share_sender_id_user_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_collection_share" ADD CONSTRAINT "social_collection_share_recipient_id_user_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "social_collection_share_pair_idx" ON "social_collection_share" USING btree ("sender_id","recipient_id","collection_id");--> statement-breakpoint
CREATE INDEX "social_collection_share_recipient_idx" ON "social_collection_share" USING btree ("recipient_id","status");--> statement-breakpoint
CREATE TABLE "social_collection_takedown" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"notice_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "social_collection_takedown_idx" ON "social_collection_takedown" USING btree ("sender_id","collection_id");
