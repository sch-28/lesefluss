import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { getDiscussion } from "~/lib/social/buddy-read-discussion";
import { requestCapabilities, requestClientRev, socialGetById } from "~/lib/social/http";

/** The last page a page-book client shows; anything else is ignored. */
function shownThroughPage(stated: string | null): number | undefined {
	return stated && /^\d{1,7}$/.test(stated) ? Number(stated) : undefined;
}

export const Route = createFileRoute("/api/social/buddy-read-discussion")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialGetById({
				limit: { key: "buddy-read-discussion", max: 120, windowMs: 60_000 },
				run: (userId, id, request) => {
					const params = new URL(request.url).searchParams;
					return getDiscussion(
						userId,
						id,
						new Date(),
						requestClientRev(request, params.get("rev")),
						{
							capabilities: requestCapabilities(request),
							shownThroughPage: shownThroughPage(params.get("through")),
						},
					);
				},
			}),
		},
	},
});
