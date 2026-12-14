// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../sync/server-clock", () => ({ serverNow: () => 5000 }));
afterAll(close);

const { rePointBook } = await import("../move");
const { clearPlace } = await import("../move-out");

type PlaceRow = {
	source_connector_id: string | null;
	source_path: string | null;
	place_updated_at: number;
	updated_at: number;
};
const place = () =>
	raw
		.prepare(
			"SELECT source_connector_id, source_path, place_updated_at, updated_at FROM books WHERE id = 'b1'",
		)
		.get() as PlaceRow;

function insert(cols: { deleted?: boolean; isCopy?: boolean; at?: string } = {}) {
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, place_updated_at, is_copy, source_connector_id, source_path)
			 VALUES ('b1', 'Book', 'pdf', 0, 0, 0, 0, 500, ?, 1000, 1000, 0, ?, ?, ?)`,
		)
		.run(
			cols.deleted ? 1 : 0,
			cols.isCopy ? 1 : 0,
			cols.at ?? null,
			cols.at ? "books/a.pdf" : null,
		);
}

describe("rePointBook, the move's one write (LESE-397.3)", () => {
	beforeEach(() => insert());

	it("points the book at the connection's key and stamps the place revision only", async () => {
		await rePointBook("b1", "conn-1", "books/a.pdf");
		expect(place()).toEqual({
			source_connector_id: "conn-1",
			source_path: "books/a.pdf",
			place_updated_at: 5000,
			updated_at: 1000,
		});
	});

	it("leaves a deleted book or a copy where it was", async () => {
		for (const cols of [{ deleted: true }, { isCopy: true }]) {
			insert(cols);
			await rePointBook("b1", "conn-1", "books/a.pdf");
			expect(place()).toMatchObject({ source_connector_id: null, place_updated_at: 0 });
		}
	});
});

describe("clearPlace, a move out's one write (LESE-397.4)", () => {
	it("clears the pair and stamps the revision while the book is at that connection", async () => {
		insert({ at: "conn-1" });
		await clearPlace("b1", "conn-1");
		expect(place()).toEqual({
			source_connector_id: null,
			source_path: null,
			place_updated_at: 5000,
			updated_at: 1000,
		});
	});

	it("leaves a book at another connection, a deleted book and a copy alone", async () => {
		for (const cols of [
			{ at: "conn-2" },
			{ at: "conn-1", deleted: true },
			{ at: "conn-1", isCopy: true },
		]) {
			insert(cols);
			await clearPlace("b1", "conn-1");
			expect(place()).toMatchObject({ source_connector_id: cols.at, place_updated_at: 0 });
		}
	});
});
