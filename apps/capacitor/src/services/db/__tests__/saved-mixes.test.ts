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

const queries = await import("../queries/saved-mixes");

const saved = (id: string, name: string) => ({
	id,
	name,
	mix: { master: 0.4, layers: { rain: 0.6, whales: 0.2 } },
});

describe("saved mix queries", () => {
	beforeEach(() => {
		raw.exec("DELETE FROM saved_mixes");
	});

	it("lists mixes oldest first, with sounds this version does not know", async () => {
		await queries.addSavedMix(saved("b", "Second"), 20);
		await queries.addSavedMix(saved("a", "First"), 10);
		expect(await queries.getSavedMixes()).toEqual([saved("a", "First"), saved("b", "Second")]);
	});

	it("renames, hides a deleted mix and brings it back on undo", async () => {
		await queries.addSavedMix(saved("a", "First"), 10);
		await queries.renameSavedMix("a", "Night", 30);
		await queries.setSavedMixDeleted("a", true, 40);
		expect(await queries.getSavedMixes()).toEqual([]);
		await queries.setSavedMixDeleted("a", false, 50);
		expect(await queries.getSavedMixes()).toEqual([saved("a", "Night")]);
	});

	it("stamps a change after the row's own stamp, even one made ahead of the clock", async () => {
		await queries.addSavedMix(saved("a", "First"), 9000);
		await queries.renameSavedMix("a", "Night", 5000);
		await queries.setSavedMixDeleted("a", true, 5000);
		const [row] = await queries.getAllSavedMixesForSync();
		expect(row).toMatchObject({ name: "Night", deleted: true, updatedAt: 9002 });
	});

	it("hands sync the deleted mixes too, and takes only newer rows from it", async () => {
		await queries.addSavedMix(saved("a", "First"), 10);
		await queries.setSavedMixDeleted("a", true, 20);
		const [row] = await queries.getAllSavedMixesForSync();
		expect(row).toMatchObject({ id: "a", deleted: true, updatedAt: 20 });
		if (!row) throw new Error("no row");
		await queries.upsertSavedMixes([{ ...row, deleted: false, updatedAt: 15 }]);
		expect(await queries.getSavedMixes()).toEqual([]);
		await queries.upsertSavedMixes([{ ...row, name: "Back", deleted: false, updatedAt: 30 }]);
		expect(await queries.getSavedMixes()).toEqual([saved("a", "Back")]);
	});
});

describe("migration 0125", () => {
	it("adds the table and leaves the settings untouched", () => {
		const old = createTestDb({ stopBefore: "0125_saved_mixes" });
		try {
			old.raw.exec("INSERT INTO settings (id, wpm, updated_at) VALUES (1, 420, 5)");
			const before = old.raw.prepare("SELECT * FROM settings").get();
			applyMigration(old.raw, "0125_saved_mixes");
			expect(old.raw.prepare("SELECT * FROM settings").get()).toEqual(before);
			expect(old.raw.prepare("SELECT count(*) AS n FROM saved_mixes").get()).toEqual({ n: 0 });
		} finally {
			old.close();
		}
	});
});
