import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { originalPartUrls, originalRouteGuard } from "~/lib/originals/service";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/originals/parts")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				const guard = originalRouteGuard(context.user.id, "parts");
				if ("response" in guard) return guard.response;
				const body = await request.json().catch(() => null);
				return originalPartUrls(guard.store, context.user.id, body);
			},
		},
	},
});
