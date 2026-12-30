import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db, writeTransaction } from "../index";
import { books, type PageMarkRow, type PageMarkSyncRow, pageMarks } from "../schema";

// SQLite takes at most 999 bound parameters: 12 a full row, 1 an id, 3 an id with its stamp.
const ROWS_PER_INSERT = 50;
const IDS_PER_QUERY = 500;
const STAMPS_PER_UPDATE = 200;

/** Of these books, the ones deleted on this device. */
export async function getDeletedBookIdsAmong(ids: readonly string[]): Promise<Set<string>> {
	const unique = [...new Set(ids)];
	const deleted = new Set<string>();
	for (let i = 0; i < unique.length; i += IDS_PER_QUERY) {
		const rows = await db
			.select({ id: books.id })
			.from(books)
			.where(and(inArray(books.id, unique.slice(i, i + IDS_PER_QUERY)), eq(books.deleted, true)));
		for (const row of rows) deleted.add(row.id);
	}
	return deleted;
}

/** The book's marks, without tombstones, oldest first so later strokes draw over earlier ones. */
export async function getPageMarksByBook(bookId: string): Promise<PageMarkRow[]> {
	return db
		.select()
		.from(pageMarks)
		.where(and(eq(pageMarks.bookId, bookId), eq(pageMarks.deleted, false)))
		.orderBy(asc(pageMarks.createdAt), asc(pageMarks.id));
}

/** Writes all of `items` or, when any of it fails, none. */
async function allOrNone<T>(
	items: readonly T[],
	perStatement: number,
	write: (tx: Pick<typeof db, "insert" | "update">, chunk: T[]) => PromiseLike<unknown>,
): Promise<void> {
	if (items.length <= perStatement) {
		if (items.length > 0) await write(db, [...items]);
		return;
	}
	await writeTransaction(async (tx) => {
		for (let i = 0; i < items.length; i += perStatement)
			await write(tx, items.slice(i, i + perStatement));
	});
}

export function addPageMarks(rows: readonly PageMarkRow[]): Promise<void> {
	return allOrNone(rows, ROWS_PER_INSERT, (tx, chunk) => tx.insert(pageMarks).values(chunk));
}

/** Local writes clear `pushedAt`: a stamp at or below the last push still goes out. */
export function setPageMarksDeleted(
	ids: readonly string[],
	deleted: boolean,
	now = Date.now(),
): Promise<void> {
	return allOrNone(ids, IDS_PER_QUERY, (tx, chunk) =>
		tx
			.update(pageMarks)
			.set({ deleted, updatedAt: now, pushedAt: null })
			.where(inArray(pageMarks.id, chunk)),
	);
}

/**
 * A mark moved or rewritten: its look, place and words, kept under the same id. Its stamp passes
 * one a sync wrote meanwhile. Answers false when the mark is deleted or gone, and changes nothing.
 */
export async function updatePageMark(row: PageMarkRow): Promise<boolean> {
	const { color, width, geom, text, updatedAt } = row;
	const isKept = and(eq(pageMarks.id, row.id), eq(pageMarks.deleted, false));
	await db
		.update(pageMarks)
		.set({
			color,
			width,
			geom,
			text,
			updatedAt: sql`max(cast(${updatedAt} as integer), ${pageMarks.updatedAt} + 1)`,
			pushedAt: null,
		})
		.where(isKept);
	const kept = await db.select({ id: pageMarks.id }).from(pageMarks).where(isKept);
	return kept.length > 0;
}

export async function getPageMarksByIds(ids: readonly string[]): Promise<PageMarkSyncRow[]> {
	const rows: PageMarkSyncRow[] = [];
	for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
		const chunk = ids.slice(i, i + IDS_PER_QUERY);
		rows.push(...(await db.select().from(pageMarks).where(inArray(pageMarks.id, chunk))));
	}
	return rows;
}

/**
 * Marks as another device or a backup left them; the caller has decided each one wins.
 * A mark erased or changed here since the caller read it keeps the local write.
 */
export async function putPageMarks(rows: readonly PageMarkSyncRow[]): Promise<void> {
	for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
		await db
			.insert(pageMarks)
			.values(rows.slice(i, i + ROWS_PER_INSERT))
			.onConflictDoUpdate({
				target: pageMarks.id,
				set: {
					bookId: sql`excluded.book_id`,
					page: sql`excluded.page`,
					kind: sql`excluded.kind`,
					color: sql`excluded.color`,
					width: sql`excluded.width`,
					geom: sql`excluded.geom`,
					text: sql`excluded.text`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
					pushedAt: sql`excluded.pushed_at`,
				},
				setWhere: sql`${pageMarks.deleted} = 0 AND excluded.updated_at > ${pageMarks.updatedAt}`,
			});
	}
}

export async function hardDeletePageMarks(ids: readonly string[]): Promise<void> {
	for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
		await db.delete(pageMarks).where(inArray(pageMarks.id, ids.slice(i, i + IDS_PER_QUERY)));
	}
}

/** Marks changed since the server last took them, tombstones included. */
export async function getUnpushedPageMarks(): Promise<PageMarkSyncRow[]> {
	return db
		.select()
		.from(pageMarks)
		.where(or(isNull(pageMarks.pushedAt), gt(pageMarks.updatedAt, pageMarks.pushedAt)))
		.orderBy(asc(pageMarks.updatedAt), asc(pageMarks.id));
}

/** Only a mark still at the pushed stamp: one changed during the push goes out again. */
export async function markPageMarksPushed(
	rows: readonly { id: string; updatedAt: number }[],
): Promise<void> {
	for (let i = 0; i < rows.length; i += STAMPS_PER_UPDATE) {
		const chunk = rows.slice(i, i + STAMPS_PER_UPDATE);
		const stampOf = sql.join(
			chunk.map((r) => sql`when ${r.id} then ${r.updatedAt}`),
			sql` `,
		);
		await db
			.update(pageMarks)
			.set({ pushedAt: sql`${pageMarks.updatedAt}` })
			.where(
				and(
					inArray(
						pageMarks.id,
						chunk.map((r) => r.id),
					),
					sql`${pageMarks.updatedAt} = case ${pageMarks.id} ${stampOf} end`,
				),
			);
	}
}

/** Another account holds none of them: every mark goes out again. */
export async function forgetPageMarkPushes(): Promise<void> {
	await db.update(pageMarks).set({ pushedAt: null });
}

export async function getLivePageMarks(): Promise<PageMarkSyncRow[]> {
	return db
		.select()
		.from(pageMarks)
		.where(eq(pageMarks.deleted, false))
		.orderBy(asc(pageMarks.bookId), asc(pageMarks.createdAt), asc(pageMarks.id));
}
