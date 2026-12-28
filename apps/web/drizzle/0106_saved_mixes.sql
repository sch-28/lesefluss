CREATE TABLE "sync_saved_mixes" (
	"user_id" text NOT NULL,
	"mix_id" text NOT NULL,
	"name" text NOT NULL,
	"mix" text NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "sync_saved_mixes_user_id_mix_id_pk" PRIMARY KEY("user_id","mix_id")
);
