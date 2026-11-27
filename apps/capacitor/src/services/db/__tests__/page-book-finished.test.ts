// @vitest-environment node
import { isFinished, POSITIONS_PER_PAGE, wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { getBook, writeReaderPosition } = await import("../queries/books");

const insertPageBook = (id: string, pageCount: number) =>
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, position_unit, is_active, added_at, deleted, updated_at, last_read)
			 VALUES (?, 'Scan', 'pdf', 0, 0, ?, 'page', 0, 500, 0, 1000, NULL)`,
		)
		.run(id, pageCount * POSITIONS_PER_PAGE);

let rev = 1000;
async function readTo(id: string, position: number) {
	const result = await writeReaderPosition(id, {
		wordPosition: wordPos(position),
		lastRead: rev + 1,
		baseRev: rev,
		contentRev: 1,
	});
	expect(result.isWritten).toBe(true);
	rev = (await getBook(id))?.updatedAt ?? rev;
}

beforeEach(() => {
	raw.exec("DELETE FROM books");
	rev = 1000;
});

describe("a page book's finished rule in SQL", () => {
	it.each([2, 300])("stamps a %i-page book finished on its last page, not before", async (n) => {
		insertPageBook("p1", n);
		const last = (n - 1) * POSITIONS_PER_PAGE;
		await readTo("p1", last - 1);
		const before = await getBook("p1");
		expect(before?.finishedAt).toBeNull();
		expect(before && isFinished(before)).toBe(false);
		await readTo("p1", last);
		const after = await getBook("p1");
		expect(after?.finishedAt).not.toBeNull();
		expect(after && isFinished(after)).toBe(true);
		expect(after?.wordPosition).toBe(last);
	});

	it("leaves a word book's 95 % rule alone", async () => {
		raw
			.prepare(
				`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, last_read)
				 VALUES ('w1', 'Words', 'epub', 1, 0, 300000, 0, 500, 0, 1000, NULL)`,
			)
			.run();
		await readTo("w1", 285_000);
		expect((await getBook("w1"))?.finishedAt).not.toBeNull();
		expect((await getBook("w1"))?.positionUnit).toBe("word");
	});
});
