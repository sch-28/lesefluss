import { asc, eq } from "drizzle-orm";
import { db } from "../index";
import { type CustomFontRow, customFonts } from "../schema";

export async function getCustomFontRows(): Promise<CustomFontRow[]> {
	return db.select().from(customFonts).orderBy(asc(customFonts.createdAt), asc(customFonts.id));
}

/** The same file added twice keeps its first row and name. */
export async function addCustomFont(row: CustomFontRow): Promise<void> {
	await db.insert(customFonts).values(row).onConflictDoNothing();
}

export async function renameCustomFont(id: string, name: string): Promise<void> {
	await db.update(customFonts).set({ name }).where(eq(customFonts.id, id));
}

/** The removed row, kept so the removal can be undone; null when there was none. */
export async function removeCustomFont(id: string): Promise<CustomFontRow | null> {
	const [row] = await db.select().from(customFonts).where(eq(customFonts.id, id));
	await db.delete(customFonts).where(eq(customFonts.id, id));
	return row ?? null;
}
