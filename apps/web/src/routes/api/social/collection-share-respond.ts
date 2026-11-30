import { CollectionShareRespondBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { respondToCollectionShare } from "~/lib/social/collection-shares";
import { socialPost } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-share-respond")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				limit: { key: "collection-share-respond", max: 60, windowMs: 60 * 60_000 },
				schema: CollectionShareRespondBodySchema,
				run: (userId, body) => respondToCollectionShare(userId, body),
			}),
		},
	},
});
