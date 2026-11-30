import { CollectionShareBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { readCollectionShare, shareCollection } from "~/lib/social/collection-shares";
import { socialGetById, socialPost } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-share")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialGetById({
				limit: { key: "collection-share-read", max: 120, windowMs: 60 * 60_000 },
				run: (userId, id) => readCollectionShare(userId, id),
			}),
			// Burst guard only; the daily cap is counted in Postgres.
			POST: socialPost({
				limit: { key: "collection-share", max: 20, windowMs: 10 * 60_000 },
				schema: CollectionShareBodySchema,
				run: (userId, body) => shareCollection(userId, body),
			}),
		},
	},
});
