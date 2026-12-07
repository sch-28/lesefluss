// @vitest-environment node
import { bookStatus, isFinished, POSITIONS_PER_PAGE, wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { getBook, markBookFinished, markBookNotFinished, updateBook, writeReaderPosition } =
	await import("../queries/books");

const insertBook = (id: string, wordCount: number, unit: "word" | "page" = "word") =>
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, position_unit, is_active, added_at, deleted, updated_at, last_read)
			 VALUES (?, 'Book', 'epub', 0, 0, ?, ?, 0, 500, 0, 1000, NULL)`,
		)
		.run(id, wordCount, unit);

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

describe("finished is stored, never derived from the place (LESE-327)", () => {
	it("a position write never finishes a book: not on a page book's last page, not at 99 %", async () => {
		insertBook("p1", 3 * POSITIONS_PER_PAGE, "page");
		await readTo("p1", 2 * POSITIONS_PER_PAGE);
		insertBook("w1", 300_000);
		await readTo("w1", 297_000);
		for (const id of ["p1", "w1"]) {
			const book = await getBook(id);
			expect(book?.finishedAt).toBeNull();
			expect(book && isFinished(book)).toBe(false);
		}
	});

	it("Mark as finished stores the time once, with its own revision, wherever the place is", async () => {
		insertBook("b1", 1000);
		await readTo("b1", 10);
		expect(await markBookFinished("b1", 4000)).toBe(true);
		const book = await getBook("b1");
		expect(book?.finishedAt).toBe(4000);
		expect(book?.finishedUpdatedAt).toBeGreaterThan(0);
		expect(book?.updatedAt).toBe(rev);
		expect(await markBookFinished("b1", 9000)).toBe(false);
		expect((await getBook("b1"))?.finishedAt).toBe(4000);
	});

	it("a finished book moved back in stays finished", async () => {
		insertBook("b1", 1000);
		await markBookFinished("b1", 4000);
		await readTo("b1", 100);
		expect((await getBook("b1"))?.finishedAt).toBe(4000);
	});

	it("Mark as finished lifts a stored Reading; Mark as not finished clears the finish and a stored Finished", async () => {
		insertBook("b1", 1000);
		await updateBook("b1", { status: "reading" });
		await markBookFinished("b1", 4000);
		expect((await getBook("b1"))?.status).toBeNull();
		await updateBook("b1", { status: "finished" });
		const before = (await getBook("b1"))?.finishedUpdatedAt ?? 0;
		await markBookNotFinished("b1");
		const book = await getBook("b1");
		expect(book?.finishedAt).toBeNull();
		expect(book?.status).toBeNull();
		expect(book?.finishedUpdatedAt).toBeGreaterThan(before);
	});

	it("a book on a stored Reading shows Finished once finished and Reading again after Mark as not finished (LESE-331)", async () => {
		insertBook("b1", 1000);
		await readTo("b1", 400);
		await updateBook("b1", { status: "reading", firstSittingAt: 900 });
		const shown = async () => {
			const book = await getBook("b1");
			return book && bookStatus(book);
		};
		await markBookFinished("b1", 4000);
		expect(await shown()).toBe("finished");
		await markBookNotFinished("b1");
		expect(await shown()).toBe("reading");
	});

	it("each mark lands above the last revision, even within one millisecond", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			insertBook("b1", 1000);
			await markBookFinished("b1", 4000);
			const finished = (await getBook("b1"))?.finishedUpdatedAt ?? 0;
			await markBookNotFinished("b1");
			const undone = (await getBook("b1"))?.finishedUpdatedAt ?? 0;
			await markBookFinished("b1", 4000);
			expect(undone).toBeGreaterThan(finished);
			expect((await getBook("b1"))?.finishedUpdatedAt).toBeGreaterThan(undone);
		} finally {
			vi.useRealTimers();
		}
	});

	it("Mark as finished on a finished book lifts a stored status and keeps the first finish", async () => {
		insertBook("b1", 1000);
		await markBookFinished("b1", 4000);
		await updateBook("b1", { status: "reading" });
		expect(await markBookFinished("b1", 9000)).toBe(false);
		expect(await getBook("b1")).toMatchObject({ finishedAt: 4000, status: null });
	});

	it("a missing book is neither finished nor unfinished", async () => {
		expect(await markBookFinished("nope")).toBe(false);
		await expect(markBookNotFinished("nope")).resolves.toBeUndefined();
	});
});
