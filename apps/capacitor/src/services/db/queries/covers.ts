import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { bookContent, bookCustomCovers, books, series } from "../schema";

export type StoredCover = { table: "book" | "series"; id: string };

/** Books and series whose stored cover is longer than `minChars`. */
export async function getOversizedCovers(minChars: number): Promise<StoredCover[]> {
	const bookRows = await db
		.select({ id: bookContent.bookId })
		.from(bookContent)
		.where(gt(sql`length(${bookContent.coverImage})`, minChars));
	const seriesRows = await db
		.select({ id: series.id })
		.from(series)
		.where(gt(sql`length(${series.coverImage})`, minChars));
	return [
		...bookRows.map(({ id }) => ({ table: "book" as const, id })),
		...seriesRows.map(({ id }) => ({ table: "series" as const, id })),
	];
}

export async function getStoredCover(cover: StoredCover): Promise<string | null> {
	if (cover.table === "book") {
		const rows = await db
			.select({ coverImage: bookContent.coverImage })
			.from(bookContent)
			.where(eq(bookContent.bookId, cover.id));
		return rows[0]?.coverImage ?? null;
	}
	const rows = await db
		.select({ coverImage: series.coverImage })
		.from(series)
		.where(eq(series.id, cover.id));
	return rows[0]?.coverImage ?? null;
}

/**
 * Writes only the cover column, and only while it still holds `from`: a cover
 * replaced or deleted since it was read stays as it now is. No sync stamp
 * moves. Series rows are still pushed whole, and the server takes an equal
 * stamp, so a shrunk series cover reaches the server on the next push.
 */
export async function replaceStoredCover(
	cover: StoredCover,
	from: string,
	to: string,
): Promise<void> {
	if (cover.table === "book") {
		await db
			.update(bookContent)
			.set({ coverImage: to })
			.where(and(eq(bookContent.bookId, cover.id), eq(bookContent.coverImage, from)));
		return;
	}
	await db
		.update(series)
		.set({ coverImage: to })
		.where(and(eq(series.id, cover.id), eq(series.coverImage, from)));
}

/** The cover a book shows: the one the reader picked, else the file's. */
export async function getBookDisplayCover(id: string): Promise<string | null> {
	const rows = await db
		.select({ customCover: bookCustomCovers.image, coverImage: bookContent.coverImage })
		.from(books)
		.leftJoin(bookContent, eq(bookContent.bookId, books.id))
		.leftJoin(bookCustomCovers, eq(bookCustomCovers.bookId, books.id))
		.where(eq(books.id, id));
	const row = rows[0];
	return row?.customCover ?? row?.coverImage ?? null;
}

/**
 * The reader's pick for a book's cover, or null to show the file's again. Stamped
 * above whatever this device holds so the pick always lands; the file's cover is
 * never touched.
 */
export async function setBookCustomCover(
	id: string,
	image: string | null,
	occurredAt: number = serverNow(),
): Promise<void> {
	await writeCustomCoverImage(id, image);
	await db
		.update(books)
		.set({ customCoverUpdatedAt: sql`max(${books.customCoverUpdatedAt} + 1, ${occurredAt})` })
		.where(eq(books.id, id));
}

/** The reader's pick for a book's cover, null when none is picked. */
export async function getBookCustomCover(id: string): Promise<string | null> {
	const [row] = await db
		.select({ image: bookCustomCovers.image })
		.from(bookCustomCovers)
		.where(eq(bookCustomCovers.bookId, id));
	return row?.image ?? null;
}

// Keeps each statement well under SQLite's bound-parameter limit.
const ID_CHUNK = 500;

/** The picked covers of these books; a book without one is left out. */
export async function getCustomCovers(ids: readonly string[]): Promise<Map<string, string>> {
	const covers = new Map<string, string>();
	for (let i = 0; i < ids.length; i += ID_CHUNK) {
		const rows = await db
			.select()
			.from(bookCustomCovers)
			.where(inArray(bookCustomCovers.bookId, ids.slice(i, i + ID_CHUNK)));
		for (const row of rows) covers.set(row.bookId, row.image);
	}
	return covers;
}

/**
 * Takes a cover the server holds at `revision`, unless this device's pick is
 * as new. The picture lands before its stamp: a stamp without its picture would
 * tell the next pull this device already holds it.
 */
export async function takeServerCustomCover(
	id: string,
	image: string | null,
	revision: number,
): Promise<void> {
	const isNewer = lt(books.customCoverUpdatedAt, revision);
	const [local] = await db
		.select({ id: books.id })
		.from(books)
		.where(and(eq(books.id, id), isNewer));
	if (!local) return;
	await writeCustomCoverImage(id, image);
	await db
		.update(books)
		.set({ customCoverUpdatedAt: revision })
		.where(and(eq(books.id, id), isNewer));
}

/** Stores a book's picked picture, or with null removes it; the stamp is the caller's to set. */
export async function writeCustomCoverImage(id: string, image: string | null): Promise<void> {
	if (image === null) {
		await db.delete(bookCustomCovers).where(eq(bookCustomCovers.bookId, id));
		return;
	}
	await db
		.insert(bookCustomCovers)
		.values({ bookId: id, image })
		.onConflictDoUpdate({ target: bookCustomCovers.bookId, set: { image } });
}
