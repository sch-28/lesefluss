import { SyncPullBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { answerPull, enforceSyncRateLimit } from "~/lib/sync-pull";

/**
 * GET /api/sync with the have-lists in the body: several hundred revised books
 * outgrow the header a proxy or Node accepts. Same answer, same budget.
 */
export const Route = createFileRoute("/api/sync/pull")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforceSyncRateLimit(userId);
				if (limited) return limited;
				const parsed = SyncPullBodySchema.safeParse(await request.json().catch(() => null));
				if (!parsed.success) return Response.json({ error: "Invalid pull" }, { status: 400 });
				const { have, haveRevs, havePictures } = parsed.data;
				return answerPull(userId, request, new Set(have), haveRevs ?? null, havePictures ?? null);
			},
		},
	},
});
