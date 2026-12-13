import type { CustomThemeContent } from "@lesefluss/core";
import { asc, eq } from "drizzle-orm";
import type { CustomTheme } from "../../../theme/custom-theme";
import { db } from "../index";
import { type CustomThemeRow, customThemes } from "../schema";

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

export async function addCustomTheme(theme: CustomTheme, now = Date.now()): Promise<void> {
	await db
		.insert(customThemes)
		.values({ id: theme.id, ...contentColumns(theme), createdAt: now, updatedAt: now });
}

export async function updateCustomTheme(theme: CustomTheme, now = Date.now()): Promise<void> {
	await db
		.update(customThemes)
		.set({ ...contentColumns(theme), updatedAt: now })
		.where(eq(customThemes.id, theme.id));
}

/** Delete tombstones a theme; its Undo lifts the tombstone. */
export async function setCustomThemeDeleted(id: string, deleted: boolean, now = Date.now()) {
	await db.update(customThemes).set({ deleted, updatedAt: now }).where(eq(customThemes.id, id));
}
