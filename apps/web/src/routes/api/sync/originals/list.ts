import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { listOriginals, originalRouteGuard } from "~/lib/originals/service";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/originals/list")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: async ({ context }) => {
				const guard = originalRouteGuard(context.user.id, "list");
				if ("response" in guard) return guard.response;
				return listOriginals(context.user.id);
			},
		},
	},
});
