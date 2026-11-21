// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../../services/db/__tests__/test-db";

const store = new Map<string, string>();
vi.stubGlobal("window", globalThis);
vi.stubGlobal("localStorage", {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => store.set(k, v),
	removeItem: (k: string) => store.delete(k),
	clear: () => store.clear(),
});

const { db, raw, close } = createTestDb();
vi.mock("../../../services/db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("../../../services/sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../../components/toast", () => ({ toast: { error: vi.fn() } }));
vi.mock("../../../services/telemetry", () => ({
	reportEvent: vi.fn(),
	errorMessage: (e: unknown) => String(e),
}));

const { writeBookPosition } = await import("../../../pages/reader/position-write");
const { nextPositionRevision } = await import("../../../services/db/queries/books");
const { createSaveWriter } = await import("../save-writer");

const row = () =>
	raw.prepare("SELECT word_position, updated_at, last_read FROM books WHERE id = 'b1'").get() as {
		word_position: number;
		updated_at: number;
		last_read: number;
	};

let clock = 0;
const writer = (onStale = vi.fn()) => {
	const qc = new QueryClient();
	return createSaveWriter({
		bookId: "b1",
		seriesId: null,
		contentRev: 1,
		baseRev: 1000,
		persistedWord: 100,
		write: (input) => writeBookPosition(qc, input),
		stampAt: nextPositionRevision,
		now: () => clock,
		onStale,
	});
};

beforeEach(() => {
	localStorage.clear();
	clock = 10_000;
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, last_read)
			 VALUES ('b1', 'Book', 'epub', 1, 100, 1000, 0, 500, 0, 1000, 1000, 1000)`,
		)
		.run();
});

describe("save writer on the real position write", () => {
	it("lands the newest save with the time it was read", async () => {
		const w = writer();
		w.save(150, "settle");
		clock = 12_000;
		w.save(160, "settle");
		w.save(170, "settle");
		clock = 90_000;
		await w.flush();
		expect(row()).toEqual({ word_position: 170, updated_at: 12_000, last_read: 12_000 });
		await w.dispose();
	});

	it("does not replace a row another device stored after the queued save was read", async () => {
		const onStale = vi.fn();
		const w = writer(onStale);
		w.save(150, "settle");
		clock = 11_000;
		w.save(160, "settle");
		raw.exec("UPDATE books SET word_position = 400, updated_at = 11_500 WHERE id = 'b1'");
		await w.flush();
		expect(row().word_position).toBe(400);
		expect(onStale).toHaveBeenCalledWith({ wordPosition: 400, updatedAt: 11_500 });
		await w.dispose();
	});
});
