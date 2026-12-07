import { CollectionShareIdBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { revokeCollectionShare } from "~/lib/social/collection-shares";
import { socialPost } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-share-revoke")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				limit: { key: "collection-share-revoke", max: 60, windowMs: 60 * 60_000 },
				schema: CollectionShareIdBodySchema,
				run: (userId, body) => revokeCollectionShare(userId, body.shareId),
			}),
		},
	},
});
