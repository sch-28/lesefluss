import {
	PAGE_MARKS_MAX_BYTES_PER_BOOK,
	PAGE_MARKS_MAX_PER_BOOK,
	PAGE_MARKS_MAX_PER_PAGE,
	pageMarkBytes,
	pageMarkTombstone,
	type SyncPageMark,
} from "@lesefluss/core";
import { and, count, eq, inArray, sql, sum } from "drizzle-orm";
import type { Tx } from "~/db";
import { type NewSyncPageMark, syncBooks, syncPageMarks } from "~/db/schema";

// 14 bound columns per row stays far under Postgres' 65535 parameters.
const CHUNK_SIZE = 1000;

export type PageMarkUpsertResult = {
	/** Marks of books the account does not hold (yet). */
	held: string[];
	/** Marks past a page's or a book's limit, and those of a deleted or withheld book. */
	dropped: number;
};

type Tally = { live: Map<string, number>; bytes: Map<string, number>; onPage: Map<string, number> };

const pageKey = (bookId: string, page: number) => `${bookId}:${page}`;
const bump = (map: Map<string, number>, key: string, by: number) =>
	map.set(key, (map.get(key) ?? 0) + by);

/**
 * Last-write-wins upsert of pushed page marks, inside `tx`. A tombstone is
 * final, as with bookmarks: no push brings a deleted mark back. A mark that
 * would take its page or book past the limits the app draws within is
 * dropped, so devices drawing apart cannot together outgrow them. Pushes of
 * one account run one at a time, so the limits hold between them too.
 */
export async function upsertSyncPageMarks(
	tx: Tx,
	userId: string,
	marks: SyncPageMark[],
	withheld: ReadonlySet<string>,
	now = new Date(),
): Promise<PageMarkUpsertResult> {
	await tx.execute(
		sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sync-page-marks-upsert:${userId}`}, 0))`,
	);
	const byId = new Map<string, SyncPageMark>();
	for (const m of marks) {
		const seen = byId.get(m.markId);
		if (!seen || m.deleted || (!seen.deleted && m.updatedAt > seen.updatedAt)) {
			byId.set(m.markId, m);
		}
	}
	const pushed = [...byId.values()];
	const bookIds = [...new Set(pushed.map((m) => m.bookId))];
	const books =
		bookIds.length === 0
			? []
			: await tx
					.select({ bookId: syncBooks.bookId, deleted: syncBooks.deleted })
					.from(syncBooks)
					.where(and(eq(syncBooks.userId, userId), inArray(syncBooks.bookId, bookIds)));
	const liveBooks = new Set(
		books.filter((b) => !b.deleted && !withheld.has(b.bookId)).map((b) => b.bookId),
	);
	const known = new Set(books.map((b) => b.bookId));
	const held = pushed.filter((m) => !known.has(m.bookId)).map((m) => m.markId);
	const onLiveBooks = pushed.filter((m) => liveBooks.has(m.bookId));
	let dropped = pushed.length - held.length - onLiveBooks.length;

	const existing = await existingMarks(
		tx,
		userId,
		onLiveBooks.map((m) => m.markId),
	);
	// A delete of a mark never stored here has nothing to stop: only its own device ever held it.
	const winners = onLiveBooks.filter((m) => {
		const stored = existing.get(m.markId);
		if (!stored) return !m.deleted;
		return !stored.deleted && (m.deleted || m.updatedAt > stored.updatedAt.getTime());
	});
	// Deletes first, so a push that erases and redraws makes room before it fills it.
	winners.sort((a, b) => Number(b.deleted) - Number(a.deleted));
	const tally = await liveTally(tx, userId, [
		...new Set(winners.flatMap((m) => [m.bookId, existing.get(m.markId)?.bookId ?? m.bookId])),
	]);
	const rows: NewSyncPageMark[] = [];
	for (const m of winners) {
		const stored = existing.get(m.markId);
		const bytes = pageMarkBytes(m);
		const take = (sign: 1 | -1, mark: { bookId: string; page: number; bytes: number }) => {
			bump(tally.live, mark.bookId, sign);
			bump(tally.bytes, mark.bookId, sign * mark.bytes);
			bump(tally.onPage, pageKey(mark.bookId, mark.page), sign);
		};
		if (stored && !stored.deleted) take(-1, stored);
		if (!m.deleted) {
			take(1, { bookId: m.bookId, page: m.page, bytes });
			const fits =
				(tally.live.get(m.bookId) ?? 0) <= PAGE_MARKS_MAX_PER_BOOK &&
				(tally.bytes.get(m.bookId) ?? 0) <= PAGE_MARKS_MAX_BYTES_PER_BOOK &&
				(tally.onPage.get(pageKey(m.bookId, m.page)) ?? 0) <= PAGE_MARKS_MAX_PER_PAGE;
			if (!fits) {
				take(-1, { bookId: m.bookId, page: m.page, bytes });
				if (stored && !stored.deleted) take(1, stored);
				dropped++;
				continue;
			}
		}
		rows.push(
			m.deleted
				? pageMarkInsertValues(userId, pageMarkTombstone(m), 0, now)
				: pageMarkInsertValues(userId, m, bytes, now),
		);
	}
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await tx
			.insert(syncPageMarks)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: [syncPageMarks.userId, syncPageMarks.markId],
				set: {
					bookId: sql`excluded.book_id`,
					page: sql`excluded.page`,
					kind: sql`excluded.kind`,
					color: sql`excluded.color`,
					width: sql`excluded.width`,
					geom: sql`excluded.geom`,
					text: sql`excluded.text`,
					bytes: sql`excluded.bytes`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
					changedAt: sql`excluded.changed_at`,
				},
				setWhere: sql`sync_page_marks.deleted = false AND (excluded.deleted OR excluded.updated_at > sync_page_marks.updated_at)`,
			});
	}
	return { held, dropped };
}

async function existingMarks(tx: Tx, userId: string, markIds: string[]) {
	const found = new Map<
		string,
		{ bookId: string; page: number; bytes: number; deleted: boolean; updatedAt: Date }
	>();
	for (let i = 0; i < markIds.length; i += CHUNK_SIZE) {
		const rows = await tx
			.select({
				markId: syncPageMarks.markId,
				bookId: syncPageMarks.bookId,
				page: syncPageMarks.page,
				bytes: syncPageMarks.bytes,
				deleted: syncPageMarks.deleted,
				updatedAt: syncPageMarks.updatedAt,
			})
			.from(syncPageMarks)
			.where(
				and(
					eq(syncPageMarks.userId, userId),
					inArray(syncPageMarks.markId, markIds.slice(i, i + CHUNK_SIZE)),
				),
			);
		for (const { markId, ...row } of rows) found.set(markId, row);
	}
	return found;
}

async function liveTally(tx: Tx, userId: string, bookIds: string[]): Promise<Tally> {
	const tally: Tally = { live: new Map(), bytes: new Map(), onPage: new Map() };
	if (bookIds.length === 0) return tally;
	const rows = await tx
		.select({
			bookId: syncPageMarks.bookId,
			page: syncPageMarks.page,
			marks: count(),
			bytes: sum(syncPageMarks.bytes).mapWith(Number),
		})
		.from(syncPageMarks)
		.where(
			and(
				eq(syncPageMarks.userId, userId),
				eq(syncPageMarks.deleted, false),
				inArray(syncPageMarks.bookId, bookIds),
			),
		)
		.groupBy(syncPageMarks.bookId, syncPageMarks.page);
	for (const row of rows) {
		bump(tally.live, row.bookId, row.marks);
		bump(tally.bytes, row.bookId, row.bytes);
		bump(tally.onPage, pageKey(row.bookId, row.page), row.marks);
	}
	return tally;
}

function pageMarkInsertValues(
	userId: string,
	m: SyncPageMark,
	bytes: number,
	now: Date,
): NewSyncPageMark {
	return {
		userId,
		markId: m.markId,
		bookId: m.bookId,
		page: m.page,
		kind: m.kind,
		color: m.color,
		width: m.width,
		geom: m.geom,
		text: m.text,
		bytes,
		deleted: m.deleted,
		createdAt: new Date(m.createdAt),
		updatedAt: new Date(m.updatedAt),
		changedAt: now,
	};
}
