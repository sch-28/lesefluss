// @vitest-environment node
import { type EqualRun, revisionContentHash, WordIndex, wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => {
		raw.exec("BEGIN");
		try {
			const result = await fn(db);
			raw.exec("COMMIT");
			return result;
		} catch (err) {
			raw.exec("ROLLBACK");
			throw err;
		}
	},
}));
afterAll(close);

const { takeInBookRevision } = await import("../queries/book-revision-intake");
const { addServerBookWithContent, getBook, getBookContent, loadBookWordIndex } = await import(
	"../queries/books"
);

const REV1 = "One two three four five six seven eight nine ten.";
// "four" is gone, "new words" came in before "eight".
const REV2 = "One two three five six seven new words eight nine ten.";
const RUNS: EqualRun[] = [
	{ from: 0, to: 0, length: 3 },
	{ from: 4, to: 3, length: 3 },
	{ from: 7, to: 8, length: 3 },
];
const ID = "deadbeef";

async function seed(content = REV1, wordPosition = 5) {
	await addServerBookWithContent(
		{
			id: ID,
			title: "Counting",
			fileFormat: "txt",
			size: content.length,
			wordPosition: wordPos(wordPosition),
			wordCount: WordIndex.build(content).wordCount,
			isActive: false,
			addedAt: 1,
			updatedAt: 77,
			metadataUpdatedAt: 1,
		},
		content,
		null,
		null,
		null,
	);
	raw
		.prepare("UPDATE book_content SET image_anchors = ? WHERE book_id = ?")
		.run(JSON.stringify([{ word: 3, src: "a.png" }]), ID);
	raw
		.prepare(
			"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, created_at, updated_at) VALUES ('h', ?, 3, 1, 8, 2, 1, 1)",
		)
		.run(ID);
	raw
		.prepare(
			"INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('b', ?, 3, 1, 1)",
		)
		.run(ID);
	raw
		.prepare(
			"INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, furthest_word, updated_at) VALUES ('s', ?, 'scroll', 1, 2, 1, 5, 2, 7, 8, 1)",
		)
		.run(ID);
	raw
		.prepare(
			"INSERT INTO reading_goals (id, book_id, mode, started_at, start_word, plan_start_date, plan_start_word, target_date, daily_percent, created_at, updated_at) VALUES ('g', ?, 'pace', 1, 5, '2026-01-01', 8, '2026-02-01', 1, 1, 1)",
		)
		.run(ID);
}

const intake = (overrides: Partial<Parameters<typeof takeInBookRevision>[0]> = {}) =>
	takeInBookRevision({
		bookId: ID,
		fromRev: 1,
		toRev: 2,
		content: REV2,
		chapters: null,
		linkRanges: null,
		tokenizerVersion: 1,
		maps: [RUNS],
		...overrides,
	});

beforeEach(() => {
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM reading_sessions; DELETE FROM reading_goals; DELETE FROM book_content; DELETE FROM books;",
	);
});

describe("taking in a later revision of a book's text", () => {
	it("replaces the text and records the revision it holds", async () => {
		await seed();
		expect(await intake()).toBe(true);
		const book = await getBook(ID);
		expect(book).toMatchObject({
			contentRev: 2,
			contentHash: revisionContentHash(REV2, 1),
			wordCount: WordIndex.build(REV2).wordCount,
			// Same words, so no newer revision of the position.
			updatedAt: 77,
		});
		expect((await getBookContent(ID))?.content).toBe(REV2);
		const words = (await loadBookWordIndex(ID))?.listEntries().map((e) => e.word);
		expect(words).toContain("new");
	});

	it("keeps the position, highlights, bookmarks and sittings on the same words", async () => {
		await seed();
		await intake();
		// "six" was word 5, is word 4.
		expect((await getBook(ID))?.wordPosition).toBe(4);
		const rows = raw.prepare("SELECT * FROM highlights").all();
		// "nine" was word 8, is word 9; the end keeps its character on it.
		expect(rows[0]).toMatchObject({ end_word: 9, end_char_in_word: 2 });
		const session = raw.prepare("SELECT * FROM reading_sessions").get();
		expect(session).toMatchObject({ start_word: 2, end_word: 8, furthest_word: 9 });
		const goal = raw.prepare("SELECT start_word, plan_start_word FROM reading_goals").get();
		expect(goal).toMatchObject({ start_word: 4, plan_start_word: 9 });
	});

	it("moves what sat on a removed word to the nearest one left, losing nothing", async () => {
		await seed();
		await intake();
		const highlight = raw.prepare("SELECT * FROM highlights").get();
		// "four" is gone: the start moves on to "five" and its character offset to the word's start.
		expect(highlight).toMatchObject({ start_word: 3, start_char_in_word: 0 });
		expect(raw.prepare("SELECT word FROM bookmarks").get()).toMatchObject({ word: 3 });
		const anchors = raw.prepare("SELECT image_anchors FROM book_content").get() as {
			image_anchors: string;
		};
		expect(JSON.parse(anchors.image_anchors)).toEqual([{ word: 3, src: "a.png" }]);
		expect(raw.prepare("SELECT COUNT(*) AS n FROM highlights").get()).toMatchObject({ n: 1 });
	});

	it("refuses, writing nothing, when the book moved on from the revision", async () => {
		await seed();
		expect(await intake({ fromRev: 2, toRev: 3 })).toBe(false);
		expect(await intake({ maps: [] })).toBe(false);
		expect((await getBookContent(ID))?.content).toBe(REV1);
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 5 });
	});

	it("moves a position on a removed word to the next one left", async () => {
		await seed(REV1, 3);
		await intake();
		expect((await getBook(ID))?.wordPosition).toBe(3);
	});

	it("keeps a bookmark on a word that is still there", async () => {
		await seed();
		raw.prepare("UPDATE bookmarks SET word = 8").run();
		await intake();
		expect(raw.prepare("SELECT word FROM bookmarks").get()).toMatchObject({ word: 9 });
	});

	it("rolls everything back when the book is claimed meanwhile", async () => {
		await seed();
		expect(await intake({ claim: () => false })).toBe(false);
		expect((await getBookContent(ID))?.content).toBe(REV1);
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 5 });
		expect(raw.prepare("SELECT start_word, end_word FROM highlights").get()).toMatchObject({
			start_word: 3,
			end_word: 8,
		});
	});

	it("stores a text larger than one write in chunks", async () => {
		const big = (n: number) => `${"word ".repeat(n)}end`;
		await seed(big(120_000), 0);
		const next = `${big(120_000)} more`;
		const runs: EqualRun[] = [{ from: 0, to: 0, length: 120_001 }];
		expect(await intake({ content: next, maps: [runs] })).toBe(true);
		expect((await getBookContent(ID))?.content).toBe(next);
		expect((await loadBookWordIndex(ID))?.wordCount).toBe(120_002);
	});

	it("moves hundreds of highlights in a few statements, each on its own words", async () => {
		await seed();
		const insert = raw.prepare(
			"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, created_at, updated_at) VALUES (?, ?, ?, 0, ?, 0, 1, 1)",
		);
		for (let i = 0; i < 450; i++) insert.run(`h${i}`, ID, i % 2 ? 7 : 1, 8);
		const prepare = raw.prepare.bind(raw);
		const statements: string[] = [];
		const spy = vi.spyOn(raw, "prepare").mockImplementation((q: string) => {
			statements.push(q);
			return prepare(q);
		});
		await intake();
		spy.mockRestore();
		const highlightUpdates = statements.filter((q) => /^update "highlights"/i.test(q));
		// 451 highlights, 100 per statement.
		expect(highlightUpdates.length).toBe(5);
		const moved = raw
			.prepare(
				"SELECT start_word, end_word, COUNT(*) AS n FROM highlights WHERE id GLOB 'h[0-9]*' GROUP BY 1, 2",
			)
			.all();
		expect(moved).toEqual([
			{ start_word: 1, end_word: 9, n: 225 },
			{ start_word: 8, end_word: 9, n: 225 },
		]);
	});
});
