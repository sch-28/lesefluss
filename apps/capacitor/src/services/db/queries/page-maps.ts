import { eq } from "drizzle-orm";
import { db } from "../index";
import { type BookPageMap, bookPageMaps } from "../schema";

export async function getPageMapRow(bookId: string): Promise<BookPageMap | null> {
	const [row] = await db.select().from(bookPageMaps).where(eq(bookPageMaps.bookId, bookId));
	return row ?? null;
}

export async function putPageMapRow(row: BookPageMap): Promise<void> {
	await db
		.insert(bookPageMaps)
		.values(row)
		.onConflictDoUpdate({ target: bookPageMaps.bookId, set: row });
}
