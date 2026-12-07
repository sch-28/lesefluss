import { CollectionReadStartBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { startCollectionReadEntry } from "~/lib/social/collection-reads";
import { socialPost } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-read-start")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				limit: { key: "collection-read-start", max: 20, windowMs: 60 * 60_000 },
				schema: CollectionReadStartBodySchema,
				run: (userId, body) => startCollectionReadEntry(userId, body),
			}),
		},
	},
});
