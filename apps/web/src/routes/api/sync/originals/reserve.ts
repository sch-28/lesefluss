import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { originalRouteGuard, reserveOriginal } from "~/lib/originals/service";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/originals/reserve")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				const guard = originalRouteGuard(context.user.id, "reserve");
				if ("response" in guard) return guard.response;
				const body = await request.json().catch(() => null);
				return reserveOriginal(guard.store, context.user.id, body);
			},
		},
	},
});
