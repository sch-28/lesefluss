import {
	CUSTOM_THEMES_PUSH_MAX,
	type SyncCustomTheme,
	SyncCustomThemeSchema,
} from "@lesefluss/core";
import type { CustomThemeRow } from "../db/schema";

export function customThemeToSync(row: CustomThemeRow): SyncCustomTheme {
	const { background, foreground, surface, accent } = row;
	return {
		themeId: row.id,
		name: row.name,
		mode: row.mode,
		colors: { background, foreground, surface, accent },
		deleted: row.deleted,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/**
 * Newest wins, tombstones included: a delete's Undo lifts the tombstone with a
 * newer stamp, so a tombstone is not final. A server tombstone for a theme this
 * device never had is skipped. Rows are untrusted and validated as a theme file is.
 */
export function buildCustomThemeMerge(
	local: CustomThemeRow[],
	server: unknown[],
): { upserts: CustomThemeRow[]; rejected: number } {
	const localById = new Map(local.map((row) => [row.id, row]));
	const upserts: CustomThemeRow[] = [];
	let rejected = 0;
	for (const raw of server) {
		const parsed = SyncCustomThemeSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const theme = parsed.data;
		const mine = localById.get(theme.themeId);
		if (!mine && theme.deleted) continue;
		if (mine && theme.updatedAt <= mine.updatedAt) continue;
		upserts.push({
			id: theme.themeId,
			name: theme.name,
			mode: theme.mode,
			...theme.colors,
			deleted: theme.deleted,
			createdAt: theme.createdAt,
			updatedAt: theme.updatedAt,
		});
	}
	return { upserts, rejected };
}

/** Tombstones included. Invalid rows stay local: one would 400 the whole push. */
export function pushableCustomThemes(local: CustomThemeRow[]) {
	const rows = local.map(customThemeToSync);
	const valid = rows.filter((row) => SyncCustomThemeSchema.safeParse(row).success);
	const customThemes =
		valid.length > CUSTOM_THEMES_PUSH_MAX
			? [...valid].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, CUSTOM_THEMES_PUSH_MAX)
			: valid;
	return { customThemes, rejected: rows.length - valid.length };
}
