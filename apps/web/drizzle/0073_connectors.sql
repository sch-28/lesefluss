CREATE TABLE "sync_connectors" (
	"user_id" text NOT NULL,
	"connector_id" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"display_host" text NOT NULL,
	"plain_http" boolean DEFAULT false NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "sync_connectors_user_id_connector_id_pk" PRIMARY KEY("user_id","connector_id")
);
