import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { getBuddyReadProgress } from "~/lib/social/buddy-reads";
import { requestClientRev, socialGetById } from "~/lib/social/http";

export const Route = createFileRoute("/api/social/buddy-read-progress")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: socialGetById({
				limit: { key: "buddy-read-progress", max: 120, windowMs: 60_000 },
				run: (userId, id, request) =>
					getBuddyReadProgress(
						userId,
						id,
						new Date(),
						requestClientRev(request, new URL(request.url).searchParams.get("rev")),
					),
			}),
		},
	},
});
