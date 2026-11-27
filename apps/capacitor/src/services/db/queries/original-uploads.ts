import { eq } from "drizzle-orm";
import { db } from "../index";
import { type OriginalUpload, originalUploads } from "../schema";

export async function getOriginalUploads(): Promise<OriginalUpload[]> {
	return db.select().from(originalUploads);
}

export async function getOriginalUpload(bookId: string): Promise<OriginalUpload | null> {
	const [row] = await db.select().from(originalUploads).where(eq(originalUploads.bookId, bookId));
	return row ?? null;
}

export async function putOriginalUpload(row: OriginalUpload): Promise<void> {
	await db
		.insert(originalUploads)
		.values(row)
		.onConflictDoUpdate({ target: originalUploads.bookId, set: row });
}

export async function updateOriginalUpload(
	bookId: string,
	patch: Partial<Omit<OriginalUpload, "bookId">>,
): Promise<void> {
	await db
		.update(originalUploads)
		.set({ ...patch, updatedAt: Date.now() })
		.where(eq(originalUploads.bookId, bookId));
}

export async function deleteOriginalUpload(bookId: string): Promise<void> {
	await db.delete(originalUploads).where(eq(originalUploads.bookId, bookId));
}

export async function deleteAllOriginalUploads(): Promise<void> {
	await db.delete(originalUploads);
}

/** A merged-away copy hands its open upload to the kept book, which has the same file. */
export async function handOverOriginalUpload(id: string, mergedInto: string | null): Promise<void> {
	if (mergedInto && !(await getOriginalUpload(mergedInto))) {
		await db
			.update(originalUploads)
			.set({ bookId: mergedInto })
			.where(eq(originalUploads.bookId, id));
		return;
	}
	await deleteOriginalUpload(id);
}
