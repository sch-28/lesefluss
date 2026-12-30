import type { OwnHighlightSharesResponse } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import { requireAuth } from "~/lib/session-middleware";
import { socialAction } from "~/lib/social/http";
import { listOwnHighlightShares } from "~/lib/social/profile-highlights";

export const Route = createFileRoute("/api/social/highlight-shares")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialAction({
				limit: { key: "highlight-shares", max: 120, windowMs: 60_000 },
				run: async (userId) => {
					const body: OwnHighlightSharesResponse = {
						shares: await listOwnHighlightShares(userId),
						sharingSuspended: await isSharingSuspended(userId),
					};
					return Response.json(body, { headers: { "Cache-Control": "private, no-store" } });
				},
			}),
		},
	},
});
