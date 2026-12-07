// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0080_collection_entries" });
afterAll(close);

const snapshot = () => ({
	books: raw.prepare("SELECT * FROM books ORDER BY id").all(),
	collections: raw.prepare("SELECT * FROM collections ORDER BY id").all(),
	members: raw.prepare("SELECT * FROM collection_books ORDER BY collection_id, book_id").all(),
});

describe("migration 0080 on a library of the previous shape", () => {
	it("adds an empty entry table and leaves collections and books as they were", () => {
		raw.exec(`
			INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, series_name, series_index, source_sha256)
				VALUES ('aaaaaaaa', 'Dune', 'epub', 1, 40, 1000, 0, 5, 0, 'Dune', 1, '${"a".repeat(64)}'),
				       ('bbbbbbbb', 'Gone', 'txt', 1, 0, 10, 0, 6, 1, NULL, NULL, NULL);
			INSERT INTO collections (id, name, sort_order, ordered, series_key, created_at, updated_at)
				VALUES ('c1', 'Shelf', 0, 1, NULL, 1, 2), ('s1', 'Dune', 1, 1, 'dune', 3, 4);
			INSERT INTO collections (id, name, sort_order, deleted, created_at, updated_at) VALUES ('c0', 'Old', 2, 1, 1, 9);
			INSERT INTO collection_books (collection_id, book_id, series_index, position, updated_at)
				VALUES ('c1', 'aaaaaaaa', 3, 0.5, 7), ('s1', 'aaaaaaaa', 1, NULL, 8);
			INSERT INTO collection_books (collection_id, book_id, deleted, updated_at) VALUES ('c1', 'bbbbbbbb', 1, 9);
		`);
		const before = snapshot();

		applyMigration(raw, "0080_collection_entries");

		expect(snapshot()).toEqual(before);
		expect(raw.prepare("SELECT count(*) AS n FROM collection_entries").get()).toEqual({ n: 0 });
		expect(() =>
			raw.exec(
				"INSERT INTO collection_entries (id, collection_id, title, created_at, updated_at) VALUES ('e1', 'c1', 'x', 1, 1)",
			),
		).not.toThrow();
		expect(raw.prepare("SELECT deleted FROM collection_entries").get()).toEqual({ deleted: 0 });
	});
});
