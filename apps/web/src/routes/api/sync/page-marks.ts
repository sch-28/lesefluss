import {
	isPageMarkTime,
	PAGE_MARKS_BATCH_MAX_BYTES,
	parsePageMarkCursor,
	parseSyncCapabilities,
	SYNC_CAPABILITIES_HEADER,
	type SyncPageMarksPushAnswer,
	SyncPageMarksPushSchema,
	takesPageMarks,
	validPageMarks,
} from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { db } from "~/db";
import { cors } from "~/lib/cors-middleware";
import { readBodyCapped } from "~/lib/public-form";
import { checkLimit } from "~/lib/rate-limit";
import { requireAuth } from "~/lib/session-middleware";
import { withheldBookIds } from "~/lib/sync-capability-gate";
import { readPageMarksPage } from "~/lib/sync-page-mark-pull";
import { upsertSyncPageMarks } from "~/lib/sync-page-mark-upsert";

// JSON spends more than `pageMarkBytes` on keys and the row's other fields.
const MAX_BODY_BYTES = 2 * PAGE_MARKS_BATCH_MAX_BYTES + 1_000_000;

/** Its own budget: a first sync of a heavily drawn library takes many pages each way. */
function enforcePageMarkRateLimit(userId: string): Response | null {
	const { ok, retryAfter } = checkLimit(`sync-page-marks:${userId}`, {
		max: 120,
		windowMs: 60_000,
	});
	if (ok) return null;
	return Response.json(
		{ error: "Too many requests" },
		{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
	);
}

function capabilitiesOf(request: Request): ReadonlySet<string> | null {
	const capabilities = parseSyncCapabilities(request.headers.get(SYNC_CAPABILITIES_HEADER));
	return takesPageMarks(capabilities) ? capabilities : null;
}

const missingCapability = () =>
	Response.json({ error: "Client does not sync page marks" }, { status: 400 });

/** Marks drawn on page books' pages: pushed in batches, pulled in pages since a watermark. */
export const Route = createFileRoute("/api/sync/page-marks")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			GET: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforcePageMarkRateLimit(userId);
				if (limited) return limited;
				const capabilities = capabilitiesOf(request);
				if (!capabilities) return missingCapability();
				const params = new URL(request.url).searchParams;
				const sinceParam = params.get("since");
				const since = sinceParam === null ? Number.NaN : Number(sinceParam);
				const afterParam = params.get("after");
				const after = parsePageMarkCursor(afterParam);
				if (afterParam !== null && !after) {
					return Response.json({ error: "Invalid cursor" }, { status: 400 });
				}
				const page = await db.transaction(
					(tx) =>
						readPageMarksPage(
							tx,
							userId,
							capabilities,
							isPageMarkTime(since) ? since : null,
							after,
						),
					{ accessMode: "read only" },
				);
				return Response.json(page);
			},
			POST: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforcePageMarkRateLimit(userId);
				if (limited) return limited;
				const capabilities = capabilitiesOf(request);
				if (!capabilities) return missingCapability();
				const text = await readBodyCapped(request, MAX_BODY_BYTES);
				if (text === null) return Response.json({ error: "Payload too large" }, { status: 413 });
				let body: unknown;
				try {
					body = JSON.parse(text);
				} catch {
					return Response.json({ error: "Invalid JSON" }, { status: 400 });
				}
				const parsed = SyncPageMarksPushSchema.safeParse(body);
				if (!parsed.success) return Response.json({ error: "Invalid push" }, { status: 400 });
				const { marks, rejected } = validPageMarks(parsed.data.marks);
				const result = await db.transaction(async (tx) =>
					upsertSyncPageMarks(tx, userId, marks, await withheldBookIds(tx, userId, capabilities)),
				);
				return Response.json({
					held: result.held,
					dropped: result.dropped + rejected,
				} satisfies SyncPageMarksPushAnswer);
			},
		},
	},
});
