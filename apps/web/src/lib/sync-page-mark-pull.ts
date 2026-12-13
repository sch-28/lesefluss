import {
	formatPageMarkCursor,
	PAGE_MARKS_BATCH_MAX,
	PAGE_MARKS_BATCH_MAX_BYTES,
	type SyncPageMark,
	type SyncPageMarksPage,
} from "@lesefluss/core";
import { and, asc, eq, gt, or, type SQL } from "drizzle-orm";
import type { Tx } from "~/db";
import { syncBooks, syncPageMarks } from "~/db/schema";
import { withheldBookIds } from "~/lib/sync-capability-gate";

/**
 * Margin under the client's `since`: a write stamped just before a pull read
 * the clock can commit after that pull ran its query.
 */
const CHANGED_SKEW_MS = 5 * 60_000;

/**
 * One page of the account's marks changed since `since` (null: all of them),
 * after the cursor `after`, oldest change first. Marks of a deleted book, or
 * one this client is not sent, stay out.
 */
export async function readPageMarksPage(
	tx: Tx,
	userId: string,
	capabilities: ReadonlySet<string>,
	since: number | null,
	after: { changedAt: number; markId: string } | null,
): Promise<SyncPageMarksPage> {
	const asOf = Date.now();
	const withheld = await withheldBookIds(tx, userId, capabilities, new Date(asOf));
	const conditions: (SQL | undefined)[] = [eq(syncPageMarks.userId, userId)];
	if (since !== null) {
		conditions.push(gt(syncPageMarks.changedAt, new Date(Math.max(0, since - CHANGED_SKEW_MS))));
	}
	if (after) {
		const at = new Date(after.changedAt);
		conditions.push(
			or(
				gt(syncPageMarks.changedAt, at),
				and(eq(syncPageMarks.changedAt, at), gt(syncPageMarks.markId, after.markId)),
			),
		);
	}
	const rows = await tx
		.select({ mark: syncPageMarks })
		.from(syncPageMarks)
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, syncPageMarks.userId),
				eq(syncBooks.bookId, syncPageMarks.bookId),
				eq(syncBooks.deleted, false),
			),
		)
		.where(and(...conditions))
		.orderBy(asc(syncPageMarks.changedAt), asc(syncPageMarks.markId))
		.limit(PAGE_MARKS_BATCH_MAX);

	const marks: SyncPageMark[] = [];
	let bytes = 0;
	let last: (typeof rows)[number]["mark"] | null = null;
	for (const { mark } of rows) {
		if (last && bytes + mark.bytes > PAGE_MARKS_BATCH_MAX_BYTES) break;
		bytes += mark.bytes;
		last = mark;
		if (!withheld.has(mark.bookId)) marks.push(toSyncPageMark(mark));
	}
	const isLastPage = rows.length < PAGE_MARKS_BATCH_MAX && last === rows.at(-1)?.mark;
	return {
		marks,
		asOf,
		...(last && !isLastPage
			? { next: formatPageMarkCursor(last.changedAt.getTime(), last.markId) }
			: {}),
	};
}

function toSyncPageMark(m: typeof syncPageMarks.$inferSelect): SyncPageMark {
	return {
		markId: m.markId,
		bookId: m.bookId,
		page: m.page,
		kind: m.kind,
		color: m.color,
		width: m.width,
		geom: m.geom,
		text: m.text,
		deleted: m.deleted,
		createdAt: m.createdAt.getTime(),
		updatedAt: m.updatedAt.getTime(),
	} as SyncPageMark;
}
