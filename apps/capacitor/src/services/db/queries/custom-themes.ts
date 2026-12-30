import type { CustomThemeContent } from "@lesefluss/core";
import { asc, eq, sql } from "drizzle-orm";
import type { CustomTheme } from "../../../theme/custom-theme";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type CustomThemeRow, customThemes } from "../schema";

/** 10 bound columns per row keep a chunk under SQLite's 999 parameters. */
const CHUNK_SIZE = 50;

function fromRow(row: CustomThemeRow): CustomTheme {
	const { id, name, mode, background, foreground, surface, accent } = row;
	return { id, name, mode, colors: { background, foreground, surface, accent } };
}

function contentColumns(theme: CustomThemeContent) {
	return { name: theme.name, mode: theme.mode, ...theme.colors };
}

/** The user's themes without tombstones, oldest first, as they were made. */
export async function getCustomThemes(): Promise<CustomTheme[]> {
	const rows = await db
		.select()
		.from(customThemes)
		.where(eq(customThemes.deleted, false))
		.orderBy(asc(customThemes.createdAt), asc(customThemes.id));
	return rows.map(fromRow);
}

export async function addCustomTheme(theme: CustomTheme, now = serverNow()): Promise<void> {
	await db
		.insert(customThemes)
		.values({ id: theme.id, ...contentColumns(theme), createdAt: now, updatedAt: now });
}

export async function updateCustomTheme(theme: CustomTheme, now = serverNow()): Promise<void> {
	await db
		.update(customThemes)
		.set({ ...contentColumns(theme), updatedAt: now })
		.where(eq(customThemes.id, theme.id));
}

/** Delete tombstones a theme; its Undo lifts the tombstone. */
export async function setCustomThemeDeleted(id: string, deleted: boolean, now = serverNow()) {
	await db.update(customThemes).set({ deleted, updatedAt: now }).where(eq(customThemes.id, id));
}

/** Tombstones included: a push always resends them so deletes reach the server. */
export async function getAllCustomThemesForSync(): Promise<CustomThemeRow[]> {
	return db.select().from(customThemes);
}

/** Last-write-wins on `updatedAt`, tombstones included. */
export async function upsertCustomThemes(rows: CustomThemeRow[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(customThemes)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: customThemes.id,
				set: {
					name: sql`excluded.name`,
					mode: sql`excluded.mode`,
					background: sql`excluded.background`,
					foreground: sql`excluded.foreground`,
					surface: sql`excluded.surface`,
					accent: sql`excluded.accent`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${customThemes.updatedAt} < excluded.updated_at`,
			});
	}
}
