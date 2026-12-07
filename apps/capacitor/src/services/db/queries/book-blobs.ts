import { and, count, eq, isNull, sql } from "drizzle-orm";
import { db } from "../index";
import {
	type BookBlob,
	type BookImage,
	bookBlobs,
	bookContent,
	bookImages,
	books,
} from "../schema";
import { parseImageAnchors } from "./books";

/** Record that `row.bookId` uses blob `row.sha256`; false when the book is gone or deleted. */
async function isLiveBook(bookId: string): Promise<boolean> {
	const book = await db
		.select({ deleted: books.deleted })
		.from(books)
		.where(eq(books.id, bookId))
		.limit(1);
	return !!book[0] && !book[0].deleted;
}

export async function addBookBlob(row: typeof bookBlobs.$inferInsert): Promise<boolean> {
	if (!(await isLiveBook(row.bookId))) return false;
	await db.insert(bookBlobs).values(row).onConflictDoNothing();
	// A delete can land between the check and the insert; its cascade has then already run.
	if (await isLiveBook(row.bookId)) return true;
	await db.delete(bookBlobs).where(eq(bookBlobs.bookId, row.bookId));
	return false;
}

export async function getBookBlobs(bookId: string): Promise<BookBlob[]> {
	return db.select().from(bookBlobs).where(eq(bookBlobs.bookId, bookId));
}

export async function getBookBlob(bookId: string, sha256: string): Promise<BookBlob | null> {
	const rows = await db
		.select()
		.from(bookBlobs)
		.where(and(eq(bookBlobs.bookId, bookId), eq(bookBlobs.sha256, sha256)))
		.limit(1);
	return rows[0] ?? null;
}

export async function countBookBlobUsers(sha256: string): Promise<number> {
	const rows = await db
		.select({ n: count().as("n") })
		.from(bookBlobs)
		.where(eq(bookBlobs.sha256, sha256));
	return rows[0]?.n ?? 0;
}

export async function getReferencedBlobShas(): Promise<Set<string>> {
	const rows = await db.selectDistinct({ sha256: bookBlobs.sha256 }).from(bookBlobs);
	return new Set(rows.map((r) => r.sha256));
}

/**
 * Each blob a live book records, with the book: what image sync may upload.
 * `styled`: the book carries markup, which is what lets the server take its images.
 */
export async function getLiveBookBlobs(): Promise<
	{ bookId: string; sha256: string; mime: string; styled: boolean }[]
> {
	const rows = await db
		.select({
			bookId: bookBlobs.bookId,
			sha256: bookBlobs.sha256,
			mime: bookBlobs.mime,
			styled: sql<number>`${bookContent.markup} IS NOT NULL`.as("styled"),
		})
		.from(bookBlobs)
		.innerJoin(books, eq(books.id, bookBlobs.bookId))
		.leftJoin(bookContent, eq(bookContent.bookId, bookBlobs.bookId))
		.where(eq(books.deleted, false));
	return rows.map((row) => ({ ...row, styled: Boolean(row.styled) }));
}

/** Live books whose images still sit in `book_images`. A book with markup keeps them: its synced markup names the old keys. */
export async function getLegacyImageBookIds(): Promise<string[]> {
	const rows = await db
		.selectDistinct({ bookId: bookImages.bookId })
		.from(bookImages)
		.innerJoin(books, eq(books.id, bookImages.bookId))
		.innerJoin(bookContent, eq(bookContent.bookId, bookImages.bookId))
		.where(and(eq(books.deleted, false), isNull(bookContent.markup)));
	return rows.map((r) => r.bookId);
}

export async function getBookImageKeys(bookId: string): Promise<string[]> {
	const rows = await db
		.select({ key: bookImages.key })
		.from(bookImages)
		.where(eq(bookImages.bookId, bookId));
	return rows.map((r) => r.key);
}

export async function getBookImage(bookId: string, key: string): Promise<BookImage | null> {
	const rows = await db
		.select()
		.from(bookImages)
		.where(and(eq(bookImages.bookId, bookId), eq(bookImages.key, key)))
		.limit(1);
	return rows[0] ?? null;
}

/**
 * Point a book's image anchors at the blobs its images moved to. Only the
 * device-local anchor column changes; text, positions and `updated_at` stay.
 * Returns the new column, or null when no anchor named a moved key.
 */
export async function rekeyImageAnchors(
	bookId: string,
	shaOf: ReadonlyMap<string, string>,
): Promise<string | null> {
	const rows = await db
		.select({ imageAnchors: bookContent.imageAnchors })
		.from(bookContent)
		.where(eq(bookContent.bookId, bookId))
		.limit(1);
	const anchors = parseImageAnchors(rows[0]?.imageAnchors ?? null);
	if (!anchors.some((a) => shaOf.has(a.key))) return null;
	const json = JSON.stringify(anchors.map((a) => ({ ...a, key: shaOf.get(a.key) ?? a.key })));
	await db.update(bookContent).set({ imageAnchors: json }).where(eq(bookContent.bookId, bookId));
	return json;
}

export async function deleteBookImage(bookId: string, key: string): Promise<void> {
	await db.delete(bookImages).where(and(eq(bookImages.bookId, bookId), eq(bookImages.key, key)));
}
