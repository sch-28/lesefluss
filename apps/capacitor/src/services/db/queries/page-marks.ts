import { and, asc, eq } from "drizzle-orm";
import { db } from "../index";
import { type PageMarkRow, pageMarks } from "../schema";

/** The book's marks, without tombstones, oldest first so later strokes draw over earlier ones. */
export async function getPageMarksByBook(bookId: string): Promise<PageMarkRow[]> {
	return db
		.select()
		.from(pageMarks)
		.where(and(eq(pageMarks.bookId, bookId), eq(pageMarks.deleted, false)))
		.orderBy(asc(pageMarks.createdAt), asc(pageMarks.id));
}

export async function addPageMark(row: PageMarkRow): Promise<void> {
	await db.insert(pageMarks).values(row);
}

/** Undo tombstones a mark, redo brings it back. */
export async function setPageMarkDeleted(id: string, deleted: boolean, now = Date.now()) {
	await db.update(pageMarks).set({ deleted, updatedAt: now }).where(eq(pageMarks.id, id));
}

/** A mark moved or rewritten: its look, place and words, kept under the same id. */
export async function updatePageMark(row: PageMarkRow): Promise<void> {
	const { color, width, geom, text, updatedAt } = row;
	await db
		.update(pageMarks)
		.set({ color, width, geom, text, updatedAt })
		.where(eq(pageMarks.id, row.id));
}
