import { createFileRoute } from "@tanstack/react-router";
import { blobRouteGuard, finalizeUpload } from "~/lib/blobs/service";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/blobs/finalize")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				const guard = blobRouteGuard(context.user.id, "finalize");
				if ("response" in guard) return guard.response;
				const body = await request.json().catch(() => null);
				return finalizeUpload(guard.store, context.user.id, body);
			},
		},
	},
});
