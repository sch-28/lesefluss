import { ProfileHighlightIdBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { socialPost } from "~/lib/social/http";
import { unshareProfileHighlight } from "~/lib/social/profile-highlights";

export const Route = createFileRoute("/api/social/highlight-unshare")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				// Its own, wider bucket: removing content must work after a burst of shares, and
				// turning highlight sync off unshares every share one by one.
				limit: { key: "highlight-unshare", max: 300, windowMs: 3_600_000 },
				schema: ProfileHighlightIdBodySchema,
				run: async (userId, body) => {
					await unshareProfileHighlight(userId, body.highlightId);
				},
			}),
		},
	},
});
