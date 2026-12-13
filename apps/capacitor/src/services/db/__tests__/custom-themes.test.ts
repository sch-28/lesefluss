// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const queries = await import("../queries/custom-themes");

const theme = (id: string, name: string) => ({
	id,
	name,
	mode: "dark" as const,
	colors: { background: "#0c1a2b", foreground: "#e8eef5", surface: "#13253a", accent: "#f2a65a" },
});

describe("custom theme queries", () => {
	beforeEach(() => {
		raw.exec("DELETE FROM custom_themes");
	});

	it("lists themes oldest first and keeps every colour", async () => {
		await queries.addCustomTheme(theme("custom:b", "Second"), 20);
		await queries.addCustomTheme(theme("custom:a", "First"), 10);
		expect(await queries.getCustomThemes()).toEqual([
			theme("custom:a", "First"),
			theme("custom:b", "Second"),
		]);
	});

	it("updates a theme in place", async () => {
		await queries.addCustomTheme(theme("custom:a", "First"), 10);
		const edited = { ...theme("custom:a", "Renamed"), mode: "light" as const };
		await queries.updateCustomTheme(edited, 30);
		expect(await queries.getCustomThemes()).toEqual([edited]);
		expect(raw.prepare("SELECT created_at, updated_at FROM custom_themes").get()).toEqual({
			created_at: 10,
			updated_at: 30,
		});
	});

	it("hides a deleted theme and brings it back on undo", async () => {
		await queries.addCustomTheme(theme("custom:a", "First"), 10);
		await queries.setCustomThemeDeleted("custom:a", true, 40);
		expect(await queries.getCustomThemes()).toEqual([]);
		await queries.setCustomThemeDeleted("custom:a", false, 50);
		expect(await queries.getCustomThemes()).toEqual([theme("custom:a", "First")]);
	});
});

describe("migration 0110", () => {
	it("adds the table and leaves the settings untouched", () => {
		const old = createTestDb({ stopBefore: "0110_custom_themes" });
		try {
			old.raw.exec("INSERT INTO settings (id, wpm, updated_at) VALUES (1, 420, 5)");
			const before = old.raw.prepare("SELECT * FROM settings").get();
			applyMigration(old.raw, "0110_custom_themes");
			expect(old.raw.prepare("SELECT * FROM settings").get()).toEqual(before);
			expect(old.raw.prepare("SELECT count(*) AS n FROM custom_themes").get()).toEqual({ n: 0 });
		} finally {
			old.close();
		}
	});
});
