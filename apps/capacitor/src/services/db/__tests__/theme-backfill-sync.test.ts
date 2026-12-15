// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const SERVER_0098 = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../../../../web/drizzle/0098_theme_sync.sql",
);

const { raw: device, close } = createTestDb({ stopBefore: "0108_theme_per_mode" });
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const server = new DatabaseSync(":memory:");
afterAll(() => {
	close();
	server.close();
});

/** The server's 0098 backfill, its column adds and UPDATEs as written; the Postgres checks and new table are left out. */
function applyServer0098() {
	for (const statement of readFileSync(SERVER_0098, "utf8").split("--> statement-breakpoint")) {
		const sql = statement.trim();
		if (/^(ALTER TABLE "sync_settings" ADD COLUMN|UPDATE "sync_settings")/.test(sql))
			server.exec(sql);
	}
}

type Themes = { theme_light: string; theme_dark: string; updated_at: number };

const CASES: [readerTheme: string, themeMode: string][] = [
	["light", "manual"],
	["sepia", "manual"],
	["dark", "manual"],
	["high-contrast", "manual"],
	["light", "system"],
	["sepia", "system"],
	["dark", "system"],
	["high-contrast", "system"],
];

describe("theme backfill across server 0098 and app 0108", () => {
	beforeAll(() => {
		server.exec(
			"CREATE TABLE sync_settings (id integer PRIMARY KEY, reader_theme text NOT NULL, updated_at integer NOT NULL)",
		);
		const toDevice = device.prepare(
			"INSERT INTO settings (id, reader_theme, theme_mode, updated_at) VALUES (?, ?, ?, 5)",
		);
		const toServer = server.prepare(
			"INSERT INTO sync_settings (id, reader_theme, updated_at) VALUES (?, ?, 5)",
		);
		CASES.forEach(([readerTheme, themeMode], i) => {
			toDevice.run(i + 1, readerTheme, themeMode);
			toServer.run(i + 1, readerTheme);
		});

		applyServer0098();
		applyMigration(device, "0108_theme_per_mode");
		applyMigration(device, "0114_theme_backfill_push");
	});

	it("leaves the server with the light and dark themes the upgraded device shows", () => {
		const read = (db: typeof server, table: string, id: number) =>
			db
				.prepare(`SELECT theme_light, theme_dark, updated_at FROM ${table} WHERE id = ?`)
				.get(id) as Themes;
		CASES.forEach(([readerTheme, themeMode], i) => {
			const shown = read(device, "settings", i + 1);
			let stored = read(server, "sync_settings", i + 1);
			// The push's last-write-wins (sync-settings-upsert.ts), then the pull's (shouldAdoptServerSettings).
			if (shown.updated_at > stored.updated_at) stored = shown;
			const adopted = stored.updated_at > shown.updated_at ? stored : shown;
			const label = `${readerTheme} ${themeMode}`;
			expect({ light: stored.theme_light, dark: stored.theme_dark }, label).toEqual({
				light: shown.theme_light,
				dark: shown.theme_dark,
			});
			expect(adopted, label).toEqual(shown);
		});
	});

	it("leaves the stamp of a device whose themes already agree with the server", () => {
		const stamps = device.prepare("SELECT id, updated_at FROM settings ORDER BY id").all() as {
			id: number;
			updated_at: number;
		}[];
		expect(stamps.filter((s) => s.updated_at !== 5).map((s) => s.id)).toEqual([6, 8]);
	});
});
