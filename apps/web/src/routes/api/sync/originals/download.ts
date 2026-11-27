import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { downloadOriginal, originalRouteGuard } from "~/lib/originals/service";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/sync/originals/download")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: async ({ request, context }) => {
				const guard = originalRouteGuard(context.user.id, "download");
				if ("response" in guard) return guard.response;
				const bookId = new URL(request.url).searchParams.get("bookId");
				return downloadOriginal(guard.store, context.user.id, bookId);
			},
		},
	},
});
