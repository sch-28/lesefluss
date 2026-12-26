// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";
import { applyMigration, createTestDb } from "./test-db";

const { raw, close } = createTestDb({ stopBefore: "0122_book_custom_covers" });
afterAll(close);

describe("migration 0122 moving picked covers off the books row", () => {
	it("keeps every picked cover and its stamp, and leaves the rest without one", () => {
		raw.exec(`
			INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, custom_cover, custom_cover_updated_at)
				VALUES ('picked', 'A', 'epub', 1, 0, 0, 0, 1, 0, 'data:image/webp;base64,UElDSw==', 7),
				       ('reset', 'B', 'epub', 1, 0, 0, 0, 1, 0, NULL, 9),
				       ('never', 'C', 'epub', 1, 0, 0, 0, 1, 0, NULL, 0);
		`);

		applyMigration(raw, "0122_book_custom_covers");

		expect(raw.prepare("SELECT book_id, image FROM book_custom_covers").all()).toEqual([
			{ book_id: "picked", image: "data:image/webp;base64,UElDSw==" },
		]);
		expect(raw.prepare("SELECT id, custom_cover_updated_at FROM books ORDER BY id").all()).toEqual([
			{ id: "never", custom_cover_updated_at: 0 },
			{ id: "picked", custom_cover_updated_at: 7 },
			{ id: "reset", custom_cover_updated_at: 9 },
		]);
		const columns = raw.prepare("PRAGMA table_info(books)").all() as { name: string }[];
		expect(columns.map((c) => c.name)).not.toContain("custom_cover");
	});
});
