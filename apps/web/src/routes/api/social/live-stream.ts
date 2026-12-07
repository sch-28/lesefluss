import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { invalidPayloadResponse, requestClientRev, socialAction } from "~/lib/social/http";
import { openLiveStream } from "~/lib/social/live";
import { isUuid } from "~/lib/uuid";

export const Route = createFileRoute("/api/social/live-stream")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialAction({
				limit: { key: "live-stream", max: 30, windowMs: 60_000 },
				run: async (userId, request) => {
					const params = new URL(request.url).searchParams;
					const buddyReadId = params.get("buddyReadId") ?? "";
					if (!isUuid(buddyReadId)) return invalidPayloadResponse();
					const clientRev = requestClientRev(request, params.get("rev"));
					return openLiveStream(userId, buddyReadId, request.signal, clientRev);
				},
			}),
		},
	},
});
