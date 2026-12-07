import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { listCollectionShares } from "~/lib/social/collection-shares";
import { socialAction } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/collection-shares")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialAction({
				limit: { key: "collection-shares", max: 120, windowMs: 60_000 },
				run: (userId) => listCollectionShares(userId),
			}),
		},
	},
});
