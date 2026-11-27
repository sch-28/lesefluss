// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { applyBookMerge } = await import("../queries/books");

type PageRow = {
	position_unit: string;
	source_sha256: string | null;
	original_format: string | null;
	page_options: string | null;
	page_options_updated_at: number;
};

const row = () =>
	raw
		.prepare(
			"SELECT position_unit, source_sha256, original_format, page_options, page_options_updated_at FROM books WHERE id = 'b1'",
		)
		.get() as PageRow;

function insert(cols: { size: number; sha?: string; format?: string; optionsAt?: number }) {
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, source_sha256, original_format, page_options, page_options_updated_at)
			 VALUES ('b1', 'Book', 'pdf', ?, 0, 0, 0, 500, 0, 1000, 1000, ?, ?, ?, ?)`,
		)
		.run(
			cols.size,
			cols.sha ?? null,
			cols.format ?? null,
			cols.optionsAt ? '{"fit":"page"}' : null,
			cols.optionsAt ?? 0,
		);
}

describe("applyBookMerge on a page book's fields, guarded in SQL", () => {
	beforeEach(() => insert({ size: 0 }));

	it("turns a row without text into a page book", async () => {
		await applyBookMerge("b1", { positionUnit: "page" }, 2000);
		expect(row().position_unit).toBe("page");
	});

	it("never turns a row with text into a page book", async () => {
		insert({ size: 10 });
		await applyBookMerge("b1", { positionUnit: "page" }, 2000);
		expect(row().position_unit).toBe("word");
	});

	it("fills the fingerprint and format only while they are missing", async () => {
		await applyBookMerge("b1", { sourceSha256: "aa", originalFormat: "pdf" }, 2000);
		expect(row()).toMatchObject({ source_sha256: "aa", original_format: "pdf" });

		insert({ size: 0, sha: "kept", format: "pdf" });
		await applyBookMerge("b1", { sourceSha256: "other", originalFormat: "cbz" }, 2000);
		expect(row()).toMatchObject({ source_sha256: "kept", original_format: "pdf" });
	});

	it("takes page options only under a newer stamp", async () => {
		insert({ size: 0, optionsAt: 3000 });
		await applyBookMerge("b1", { pageOptions: null, pageOptionsUpdatedAt: 2000 }, 2000);
		expect(row()).toMatchObject({ page_options: '{"fit":"page"}', page_options_updated_at: 3000 });

		await applyBookMerge("b1", { pageOptions: null, pageOptionsUpdatedAt: 3000 }, 3000);
		expect(row().page_options).toBe('{"fit":"page"}');

		await applyBookMerge("b1", { pageOptions: null, pageOptionsUpdatedAt: 4000 }, 4000);
		expect(row()).toMatchObject({ page_options: null, page_options_updated_at: 4000 });
	});
});
