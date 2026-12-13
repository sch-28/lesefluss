import { BOOK_ID_PATTERN, type BookReadersAnswer } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { db } from "~/db";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { bookReaders } from "~/lib/social/book-readers";
import { enforceSyncRateLimit } from "~/lib/sync-pull";

/** Who reads one of the caller's own books from her file, for the move sheet's friends check. */
export const Route = createFileRoute("/api/sync/books/$id/readers")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: async ({ params, context }) => {
				const userId = context.user.id;
				const limited = enforceSyncRateLimit(userId);
				if (limited) return limited;
				if (!BOOK_ID_PATTERN.test(params.id)) {
					return Response.json({ error: "Invalid book id" }, { status: 400 });
				}
				const readers = await bookReaders(db, userId, params.id);
				// Another account's book answers like a missing one.
				if (readers === null) return Response.json({ error: "Not found" }, { status: 404 });
				const answer: BookReadersAnswer = { readers };
				return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
			},
		},
	},
});
