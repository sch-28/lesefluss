// @vitest-environment node
//
// Custom theme upsert against a real Postgres database. Skipped when
// DATABASE_URL is unset so it never breaks `pnpm test`.
import { randomUUID } from "node:crypto";
import { CUSTOM_THEME_LIMIT, type SyncCustomTheme } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { db } from "~/db";
import { syncCustomThemes, syncSettings } from "~/db/schema";
import { upsertSyncCustomThemes } from "./sync-custom-theme-upsert";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("sync_custom_themes upsert (integration)", () => {
	const userId = `test-custom-theme-upsert-${randomUUID()}`;

	afterEach(async () => {
		await db.delete(syncCustomThemes).where(eq(syncCustomThemes.userId, userId));
		await db.delete(syncSettings).where(eq(syncSettings.userId, userId));
	});

	const themeId = () => `custom:${randomUUID()}`;

	function makeTheme(overrides: Partial<SyncCustomTheme> = {}): SyncCustomTheme {
		return {
			themeId: "custom:0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d",
			name: "Dusk",
			mode: "dark",
			colors: {
				background: "#101418",
				foreground: "#e6e1d8",
				surface: "#1a2026",
				accent: "#7fb0d8",
			},
			deleted: false,
			createdAt: 1_000_000,
			updatedAt: 1_000_000,
			...overrides,
		};
	}

	async function read(id = makeTheme().themeId) {
		const [row] = await db
			.select()
			.from(syncCustomThemes)
			.where(and(eq(syncCustomThemes.userId, userId), eq(syncCustomThemes.themeId, id)));
		return row;
	}

	test("a newer edit wins and an older one is ignored", async () => {
		await upsertSyncCustomThemes(db, userId, [makeTheme()]);
		await upsertSyncCustomThemes(db, userId, [makeTheme({ name: "Dusk 2", updatedAt: 2_000_000 })]);
		await upsertSyncCustomThemes(db, userId, [makeTheme({ name: "Old", updatedAt: 1_500_000 })]);
		expect(await read()).toMatchObject({ name: "Dusk 2", background: "#101418", deleted: false });
	});

	test("a delete reaches the server, and its Undo with a newer stamp brings the theme back", async () => {
		await upsertSyncCustomThemes(db, userId, [makeTheme()]);
		await upsertSyncCustomThemes(db, userId, [makeTheme({ deleted: true, updatedAt: 2_000_000 })]);
		expect((await read())?.deleted).toBe(true);
		await upsertSyncCustomThemes(db, userId, [makeTheme({ updatedAt: 3_000_000 })]);
		expect((await read())?.deleted).toBe(false);
	});

	test(`keeps at most ${CUSTOM_THEME_LIMIT} live themes per account, tombstones aside`, async () => {
		const live = Array.from({ length: CUSTOM_THEME_LIMIT }, () =>
			makeTheme({ themeId: themeId() }),
		);
		await upsertSyncCustomThemes(db, userId, live);
		const extra = makeTheme({ themeId: themeId() });
		await upsertSyncCustomThemes(db, userId, [extra]);
		expect(await read(extra.themeId)).toBeUndefined();

		const first = live[0];
		if (!first) throw new Error("no theme");
		await upsertSyncCustomThemes(db, userId, [
			{ ...first, deleted: true, updatedAt: 2_000_000 },
			extra,
		]);
		expect((await read(extra.themeId))?.deleted).toBe(false);
	});

	test("the database refuses a stored setting that names no theme", async () => {
		await expect(
			db.insert(syncSettings).values({ userId, themeLight: "url(x)", updatedAt: new Date() }),
		).rejects.toMatchObject({ cause: { constraint: "sync_settings_theme_light_check" } });
	});
});
