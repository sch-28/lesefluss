import { CollectionReadBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { getCollectionRead, setCollectionRead } from "~/lib/social/collection-reads";
import { socialGetById, socialPost } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-read")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialGetById({
				limit: { key: "collection-read", max: 60, windowMs: 60_000 },
				run: (userId, id) => getCollectionRead(userId, id),
			}),
			POST: socialPost({
				limit: { key: "collection-read-set", max: 60, windowMs: 60 * 60_000 },
				schema: CollectionReadBodySchema,
				run: (userId, body) => setCollectionRead(userId, body),
			}),
		},
	},
});
