import { Preferences } from "@capacitor/preferences";
import {
	PAGE_MARKS_BATCH_MAX,
	PAGE_MARKS_BATCH_MAX_BYTES,
	pageMarkBytes,
	type SyncPageMark,
	type SyncPageMarksPage,
	type SyncPageMarksPushAnswer,
	validPageMarks,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import {
	forgetPageMarkPushes,
	getDeletedBookIdsAmong,
	getPageMarksByIds,
	getUnpushedPageMarks,
	hardDeletePageMarks,
	markPageMarksPushed,
	putPageMarks,
} from "../db/queries/page-marks";
import type { PageMarkSyncRow } from "../db/schema";
import { marksChanged } from "../page-marks/marks-changed";

/** Server time up to which this device holds the account's marks. */
const PAGE_MARKS_PULLED_KEY = "sync_page_marks_pulled_at";
const PAGE_MARKS_REPUSH_KEY = "sync_page_marks_repush";

/** A mark as it travels, or null for a row whose shape no longer parses. */
export function pageMarkToSync(row: PageMarkSyncRow): SyncPageMark | null {
	let geom: unknown;
	try {
		geom = JSON.parse(row.geom);
	} catch {
		return null;
	}
	const { marks } = validPageMarks([
		{
			markId: row.id,
			bookId: row.bookId,
			page: row.page,
			kind: row.kind,
			color: row.color,
			width: row.width,
			geom,
			text: row.text,
			deleted: row.deleted,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt,
		},
	]);
	return marks[0] ?? null;
}

/** `pushedAt` null: the mark is still to go out. */
export function pageMarkFromSync(mark: SyncPageMark, pushedAt: number | null): PageMarkSyncRow {
	return {
		id: mark.markId,
		bookId: mark.bookId,
		page: mark.page,
		kind: mark.kind,
		color: mark.color,
		width: mark.width,
		geom: JSON.stringify(mark.geom),
		text: mark.text,
		deleted: mark.deleted,
		createdAt: mark.createdAt,
		updatedAt: mark.updatedAt,
		pushedAt,
	};
}

export type PageMarkMerge = { put: PageMarkSyncRow[]; remove: string[] };

/**
 * Another device's marks against this one's. A deletion is final on both sides;
 * otherwise the later change wins, and a mark this device has not seen comes in.
 * Marks of books deleted here stay out.
 */
export function mergePulledPageMarks(
	local: ReadonlyMap<string, PageMarkSyncRow>,
	incoming: readonly SyncPageMark[],
	deletedBookIds: ReadonlySet<string>,
): PageMarkMerge {
	const put: PageMarkSyncRow[] = [];
	const remove: string[] = [];
	for (const mark of incoming) {
		const here = local.get(mark.markId);
		if (mark.deleted) {
			if (here) remove.push(mark.markId);
			continue;
		}
		if (deletedBookIds.has(mark.bookId)) continue;
		if (here && (here.deleted || here.updatedAt >= mark.updatedAt)) continue;
		put.push(pageMarkFromSync(mark, mark.updatedAt));
	}
	return { put, remove };
}

/**
 * A backup's marks against this device's: one it lacks, or holds older, comes in
 * to be pushed; a deletion here stays. Only marks of books held here, live.
 */
export function mergeRestoredPageMarks(
	local: ReadonlyMap<string, PageMarkSyncRow>,
	restored: readonly SyncPageMark[],
	liveBookIds: ReadonlySet<string>,
): PageMarkSyncRow[] {
	const put: PageMarkSyncRow[] = [];
	for (const mark of restored) {
		if (mark.deleted || !liveBookIds.has(mark.bookId)) continue;
		const here = local.get(mark.markId);
		if (here && (here.deleted || here.updatedAt >= mark.updatedAt)) continue;
		put.push(pageMarkFromSync(mark, null));
	}
	return put;
}

/**
 * Takes a backup's marks in. The next pull then asks for every mark again, so
 * one the account deleted since the backup goes again here too.
 * @returns how many marks came in.
 */
export async function restorePageMarks(
	restored: readonly SyncPageMark[],
	liveBookIds: ReadonlySet<string>,
): Promise<number> {
	const local = new Map(
		(await getPageMarksByIds(restored.map((m) => m.markId))).map((row) => [row.id, row]),
	);
	const put = mergeRestoredPageMarks(local, restored, liveBookIds);
	await putPageMarks(put);
	if (put.length > 0) {
		await Preferences.remove({ key: PAGE_MARKS_PULLED_KEY });
		marksChanged();
	}
	return put.length;
}

export type FetchPageMarksPage = (
	since: number | null,
	after: string | null,
) => Promise<SyncPageMarksPage>;

/**
 * Takes in what changed on the server since the last pull, page by page. The
 * watermark moves only once the last page is in, so a pull cut short starts over.
 * `fromStart` asks for every mark, as when a book this device could not read
 * before (its marks left out) now comes through.
 * @returns whether any local mark changed.
 */
export async function pullPageMarks(
	fetchPage: FetchPageMarksPage,
	fromStart = false,
): Promise<boolean> {
	await applyAccountChange();
	// Dropped up front, so a pull that fails still starts over next time.
	if (fromStart) await Preferences.remove({ key: PAGE_MARKS_PULLED_KEY });
	const since = fromStart ? null : await getPageMarksWatermark();
	let after: string | null = null;
	let asOf: number | null = null;
	let changed = false;
	let dropped = 0;
	do {
		const page: SyncPageMarksPage = await fetchPage(since, after);
		asOf ??= page.asOf;
		const { marks, rejected } = validPageMarks(page.marks);
		dropped += rejected;
		const local = new Map(
			(await getPageMarksByIds(marks.map((m) => m.markId))).map((row) => [row.id, row]),
		);
		const deletedBookIds = await getDeletedBookIdsAmong(marks.map((m) => m.bookId));
		const { put, remove } = mergePulledPageMarks(local, marks, deletedBookIds);
		await putPageMarks(put);
		await hardDeletePageMarks(remove);
		if (put.length > 0 || remove.length > 0) {
			changed = true;
			marksChanged();
		}
		if (page.next !== undefined && page.next === after) break;
		after = page.next ?? null;
	} while (after !== null);
	if (dropped > 0) log.warn("sync", `page marks: dropped ${dropped} malformed pulled mark(s)`);
	if (typeof asOf === "number" && Number.isSafeInteger(asOf) && asOf > 0) {
		await Preferences.set({ key: PAGE_MARKS_PULLED_KEY, value: String(asOf) });
	}
	return changed;
}

export type PostPageMarks = (marks: SyncPageMark[]) => Promise<SyncPageMarksPushAnswer>;

/** Rows a push carries at once, within the server's row and weight caps. */
export function pageMarkBatches(marks: readonly SyncPageMark[]): SyncPageMark[][] {
	const batches: SyncPageMark[][] = [];
	let batch: SyncPageMark[] = [];
	let bytes = 0;
	for (const mark of marks) {
		const size = pageMarkBytes(mark);
		if (
			batch.length > 0 &&
			(batch.length >= PAGE_MARKS_BATCH_MAX || bytes + size > PAGE_MARKS_BATCH_MAX_BYTES)
		) {
			batches.push(batch);
			batch = [];
			bytes = 0;
		}
		batch.push(mark);
		bytes += size;
	}
	if (batch.length > 0) batches.push(batch);
	return batches;
}

/**
 * Sends the marks changed since the server last took them, of books this push
 * carried. A mark the server holds back (its book not there yet) goes again
 * next time; one it dropped, or one too malformed to send, does not until it
 * changes again.
 */
export async function pushPageMarks(
	post: PostPageMarks,
	pushedBookIds: ReadonlySet<string>,
): Promise<void> {
	await applyAccountChange();
	const pending = (await getUnpushedPageMarks()).filter((row) => pushedBookIds.has(row.bookId));
	if (pending.length === 0) return;
	const sendable: SyncPageMark[] = [];
	const unsendable: PageMarkSyncRow[] = [];
	for (const row of pending) {
		const mark = pageMarkToSync(row);
		if (mark) sendable.push(mark);
		else unsendable.push(row);
	}
	if (unsendable.length > 0) {
		log.warn("sync", `page marks: kept ${unsendable.length} malformed mark(s) local`);
		await markPageMarksPushed(unsendable);
	}
	for (const batch of pageMarkBatches(sendable)) {
		const { held, dropped } = await post(batch);
		const heldIds = new Set(held);
		if (dropped > 0) log.warn("sync", `page marks: server dropped ${dropped} mark(s)`);
		await markPageMarksPushed(
			batch
				.filter((m) => !heldIds.has(m.markId))
				.map((m) => ({ id: m.markId, updatedAt: m.updatedAt })),
		);
	}
}

export async function getPageMarksWatermark(): Promise<number | null> {
	const { value } = await Preferences.get({ key: PAGE_MARKS_PULLED_KEY });
	const parsed = value ? Number(value) : 0;
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * For another account: the next pull asks for every mark, and every mark goes
 * out again. Only flagged here: clearing account state touches no table, the
 * rows are reset by the next pull or push.
 */
export async function forgetPageMarkSync(): Promise<void> {
	await Preferences.remove({ key: PAGE_MARKS_PULLED_KEY });
	await Preferences.set({ key: PAGE_MARKS_REPUSH_KEY, value: "1" });
}

async function applyAccountChange(): Promise<void> {
	const { value } = await Preferences.get({ key: PAGE_MARKS_REPUSH_KEY });
	if (!value) return;
	await forgetPageMarkPushes();
	await Preferences.remove({ key: PAGE_MARKS_REPUSH_KEY });
}
