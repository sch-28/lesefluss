import { and, count, eq } from "drizzle-orm";
import { db } from "../index";
import { type BookBlob, bookBlobs, books } from "../schema";

/** Record that `row.bookId` uses blob `row.sha256`; false when the book is gone or deleted. */
async function isLiveBook(bookId: string): Promise<boolean> {
	const book = await db
		.select({ deleted: books.deleted })
		.from(books)
		.where(eq(books.id, bookId))
		.limit(1);
	return !!book[0] && !book[0].deleted;
}

export async function addBookBlob(row: BookBlob): Promise<boolean> {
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
