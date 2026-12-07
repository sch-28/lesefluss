import { createFileRoute } from "@tanstack/react-router";
import { blobRouteGuard, prepareUpload } from "~/lib/blobs/service";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/blobs/prepare")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				const guard = blobRouteGuard(context.user.id, "prepare");
				if ("response" in guard) return guard.response;
				const body = await request.json().catch(() => null);
				return prepareUpload(guard.store, context.user.id, body);
			},
		},
	},
});
