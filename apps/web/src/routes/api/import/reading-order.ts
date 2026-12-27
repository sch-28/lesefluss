import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { handleReadingOrderImportRequest } from "~/lib/reading-order-import";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/import/reading-order")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				return handleReadingOrderImportRequest(request, context.user.id);
			},
		},
	},
});
