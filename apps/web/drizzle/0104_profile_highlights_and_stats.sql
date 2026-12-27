CREATE TABLE "social_profile_highlight" (
	"user_id" text NOT NULL,
	"highlight_id" text NOT NULL,
	"book_id" text NOT NULL,
	"include_note" boolean DEFAULT false NOT NULL,
	"is_spoiler" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"taken_down_at" timestamp,
	CONSTRAINT "social_profile_highlight_user_id_highlight_id_pk" PRIMARY KEY("user_id","highlight_id")
);
--> statement-breakpoint
CREATE INDEX "social_profile_highlight_book_idx" ON "social_profile_highlight" USING btree ("user_id","book_id");--> statement-breakpoint
ALTER TABLE "social_profile" ADD COLUMN "profile_stats" text[];--> statement-breakpoint
ALTER TABLE "social_profile" ADD COLUMN "profile_stats_period" text;--> statement-breakpoint
ALTER TABLE "social_profile" ADD CONSTRAINT "social_profile_stats_period_check" CHECK ("social_profile"."profile_stats_period" IS NULL OR "social_profile"."profile_stats_period" IN ('year', 'all'));--> statement-breakpoint
ALTER TABLE "social_feed_event" DROP CONSTRAINT "social_feed_event_type_check";--> statement-breakpoint
ALTER TABLE "social_feed_event" ADD CONSTRAINT "social_feed_event_type_check" CHECK ("social_feed_event"."type" IN ('started', 'finished', 'highlight'));--> statement-breakpoint
DROP INDEX "social_feed_event_book_type_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "social_feed_event_book_type_idx" ON "social_feed_event" USING btree ("actor_id","book_id","type") WHERE "social_feed_event"."type" <> 'highlight';--> statement-breakpoint
CREATE UNIQUE INDEX "social_feed_event_highlight_idx" ON "social_feed_event" USING btree ("actor_id",("payload"->>'highlightId')) WHERE "social_feed_event"."type" = 'highlight';
