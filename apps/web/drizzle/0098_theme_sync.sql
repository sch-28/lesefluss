ALTER TABLE "sync_settings" ADD COLUMN "theme_light" text DEFAULT 'light' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_settings" ADD COLUMN "theme_dark" text DEFAULT 'dark' NOT NULL;--> statement-breakpoint
UPDATE "sync_settings" SET "theme_light" = 'sepia' WHERE "reader_theme" = 'sepia';--> statement-breakpoint
UPDATE "sync_settings" SET "theme_dark" = 'high-contrast' WHERE "reader_theme" = 'high-contrast';--> statement-breakpoint
ALTER TABLE "sync_settings" ADD CONSTRAINT "sync_settings_theme_light_check" CHECK ("sync_settings"."theme_light" ~ '^([a-z0-9-]{1,64}|custom:[0-9a-f-]{36})$');--> statement-breakpoint
ALTER TABLE "sync_settings" ADD CONSTRAINT "sync_settings_theme_dark_check" CHECK ("sync_settings"."theme_dark" ~ '^([a-z0-9-]{1,64}|custom:[0-9a-f-]{36})$');--> statement-breakpoint
CREATE TABLE "sync_custom_themes" (
	"user_id" text NOT NULL,
	"theme_id" text NOT NULL,
	"name" text NOT NULL,
	"mode" text NOT NULL,
	"background" text NOT NULL,
	"foreground" text NOT NULL,
	"surface" text NOT NULL,
	"accent" text NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "sync_custom_themes_user_id_theme_id_pk" PRIMARY KEY("user_id","theme_id"),
	CONSTRAINT "sync_custom_themes_mode_check" CHECK ("sync_custom_themes"."mode" IN ('light', 'dark'))
);
