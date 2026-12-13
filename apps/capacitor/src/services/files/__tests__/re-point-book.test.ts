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

function insert(cols: { deleted?: boolean; isCopy?: boolean } = {}) {
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, place_updated_at, is_copy)
			 VALUES ('b1', 'Book', 'pdf', 0, 0, 0, 0, 500, ?, 1000, 1000, 0, ?)`,
		)
		.run(cols.deleted ? 1 : 0, cols.isCopy ? 1 : 0);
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
