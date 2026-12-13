import { CUSTOM_THEME_LIMIT, type SyncCustomTheme } from "@lesefluss/core";
import { eq, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { type NewSyncCustomTheme, syncCustomThemes } from "~/db/schema";

/**
 * Last-write-wins upsert of pushed custom themes, tombstones included. Unlike
 * the wishlist a tombstone is not final: a delete's Undo lifts it with a newer
 * stamp, and that must win on the other devices too. A theme that would take
 * the account past `CUSTOM_THEME_LIMIT` live themes is dropped. Not clamped to
 * server time, for the reason given at `goalInsertValues`.
 */
export async function upsertSyncCustomThemes(
	exec: DbExecutor,
	userId: string,
	themes: SyncCustomTheme[],
): Promise<void> {
	const byId = new Map<string, SyncCustomTheme>();
	for (const theme of themes) {
		const seen = byId.get(theme.themeId);
		if (!seen || theme.updatedAt > seen.updatedAt) byId.set(theme.themeId, theme);
	}
	if (byId.size === 0) return;

	const stored = await exec
		.select({
			themeId: syncCustomThemes.themeId,
			deleted: syncCustomThemes.deleted,
			updatedAt: syncCustomThemes.updatedAt,
		})
		.from(syncCustomThemes)
		.where(eq(syncCustomThemes.userId, userId));
	const storedById = new Map(stored.map((row) => [row.themeId, row]));
	const live = new Set(stored.filter((row) => !row.deleted).map((row) => row.themeId));

	const accepted: SyncCustomTheme[] = [];
	for (const theme of byId.values()) {
		const mine = storedById.get(theme.themeId);
		if (mine && theme.updatedAt <= mine.updatedAt.getTime()) continue;
		accepted.push(theme);
		if (theme.deleted) live.delete(theme.themeId);
	}
	const rows: NewSyncCustomTheme[] = [];
	for (const theme of accepted) {
		if (!theme.deleted && !live.has(theme.themeId)) {
			if (live.size >= CUSTOM_THEME_LIMIT) continue;
			live.add(theme.themeId);
		}
		rows.push(customThemeInsertValues(userId, theme));
	}
	if (rows.length === 0) return;

	await exec
		.insert(syncCustomThemes)
		.values(rows)
		.onConflictDoUpdate({
			target: [syncCustomThemes.userId, syncCustomThemes.themeId],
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
			setWhere: sql`excluded.updated_at > sync_custom_themes.updated_at`,
		});
}

function customThemeInsertValues(userId: string, theme: SyncCustomTheme): NewSyncCustomTheme {
	return {
		userId,
		themeId: theme.themeId,
		name: theme.name,
		mode: theme.mode,
		...theme.colors,
		deleted: theme.deleted,
		createdAt: new Date(theme.createdAt),
		updatedAt: new Date(theme.updatedAt),
	};
}
