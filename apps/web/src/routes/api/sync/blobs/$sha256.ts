import { createFileRoute } from "@tanstack/react-router";
import { blobRouteGuard, getBlob } from "~/lib/blobs/service";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/blobs/$sha256")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: async ({ params, context }) => {
				const guard = blobRouteGuard(context.user.id, "get");
				if ("response" in guard) return guard.response;
				return getBlob(guard.store, context.user.id, params.sha256);
			},
		},
	},
});
