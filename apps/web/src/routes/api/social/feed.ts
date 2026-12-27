import { FEED_INCLUDE_HIGHLIGHTS_PARAM } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { FEED_READ_LIMIT, listFeed } from "~/lib/social/feed";
import { socialAction, validTimeZone } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/feed")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialAction({
				limit: FEED_READ_LIMIT,
				run: async (userId, request) => {
					const url = new URL(request.url);
					const page = await listFeed(userId, {
						cursor: url.searchParams.get("cursor"),
						timeZone: validTimeZone(url.searchParams.get("tz")),
						includeHighlights: url.searchParams
							.getAll(FEED_INCLUDE_HIGHLIGHTS_PARAM)
							.includes("highlight"),
					});
					return Response.json(page, { headers: { "Cache-Control": "private, no-store" } });
				},
			}),
		},
	},
});
