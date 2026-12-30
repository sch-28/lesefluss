// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0108_theme_per_mode" });
afterAll(close);

type Row = { theme_light: string; theme_dark: string; theme_manual: string };

const CASES: [readerTheme: string, themeMode: string, expected: Row][] = [
	["light", "manual", { theme_light: "light", theme_dark: "dark", theme_manual: "light" }],
	["sepia", "manual", { theme_light: "sepia", theme_dark: "dark", theme_manual: "light" }],
	["dark", "manual", { theme_light: "light", theme_dark: "dark", theme_manual: "dark" }],
	[
		"high-contrast",
		"manual",
		{ theme_light: "light", theme_dark: "high-contrast", theme_manual: "dark" },
	],
	// System showed plain Light and Dark whatever was stored, so it keeps showing those.
	["light", "system", { theme_light: "light", theme_dark: "dark", theme_manual: "light" }],
	["sepia", "system", { theme_light: "light", theme_dark: "dark", theme_manual: "light" }],
	["dark", "system", { theme_light: "light", theme_dark: "dark", theme_manual: "dark" }],
	["high-contrast", "system", { theme_light: "light", theme_dark: "dark", theme_manual: "dark" }],
];

describe("migration 0108 on settings of the previous shape", () => {
	it("keeps every user's theme and mode as they saw it", () => {
		const insert = raw.prepare(
			"INSERT INTO settings (id, reader_theme, theme_mode, updated_at) VALUES (?, ?, ?, 5)",
		);
		CASES.forEach(([readerTheme, themeMode], i) => {
			insert.run(i + 1, readerTheme, themeMode);
		});
		const before = raw.prepare("SELECT * FROM settings ORDER BY id").all();

		applyMigration(raw, "0108_theme_per_mode");

		const after = raw.prepare("SELECT * FROM settings ORDER BY id").all() as Record<
			string,
			unknown
		>[];
		CASES.forEach(([readerTheme, themeMode, expected], i) => {
			expect(after[i], `${readerTheme} ${themeMode}`).toEqual({ ...before[i], ...expected });
		});
	});
});
