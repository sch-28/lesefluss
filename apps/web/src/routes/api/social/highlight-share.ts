import { PROFILE_HIGHLIGHT_RATE_LIMIT, ProfileHighlightShareBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { socialPost } from "~/lib/social/http";
import { shareProfileHighlight } from "~/lib/social/profile-highlights";

export const Route = createFileRoute("/api/social/highlight-share")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				limit: { key: "highlight-share", ...PROFILE_HIGHLIGHT_RATE_LIMIT },
				schema: ProfileHighlightShareBodySchema,
				run: (userId, body) => shareProfileHighlight(userId, body),
			}),
		},
	},
});
