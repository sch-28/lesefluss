// @vitest-environment node
import {
	alignTexts,
	type EqualRun,
	revisionContentHash,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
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
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (k: string) => stored.get(k) ?? null,
	setItem: (k: string, v: string) => stored.set(k, v),
});

const { movedHighlightIds, recordRefind } = await import("../../moved-highlights");
const { refindPulledHighlights, takeInBookRevision } = await import(
	"../queries/book-revision-intake"
);
const { addServerBookWithContent, getBook, getBookContent, loadBookWordIndex } = await import(
	"../queries/books"
);
const { getDeviceBookRevision } = await import("../queries/device-book-revisions");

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
	stored.clear();
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM reading_sessions; DELETE FROM reading_goals; DELETE FROM device_book_revisions; DELETE FROM book_content; DELETE FROM books;",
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

	it("drops the import report, which described the replaced text", async () => {
		await seed();
		raw.prepare("UPDATE book_content SET import_report = ? WHERE book_id = ?").run("{}", ID);
		expect(await intake()).toBe(true);
		expect((await getBookContent(ID))?.importReport).toBeNull();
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
	it("puts a highlight whose words a revision moved back on its text", async () => {
		await seed();
		// A mark left by an earlier revision goes once the text is found.
		recordRefind([{ id: "h2", startWord: 5, endWord: 6 }], []);
		raw
			.prepare(
				"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, text, created_at, updated_at) VALUES ('h2', ?, 3, 1, 4, 2, 'four five', 1, 1)",
			)
			.run(ID);
		// "four five" moved behind "six seven"; the map sees them deleted and inserted.
		const moved = "One two three six seven four five eight nine ten.";
		const runs: EqualRun[] = [
			{ from: 0, to: 0, length: 3 },
			{ from: 5, to: 3, length: 2 },
			{ from: 7, to: 7, length: 3 },
		];
		expect(await intake({ content: moved, maps: [runs] })).toBe(true);
		const row = raw.prepare("SELECT * FROM highlights WHERE id = 'h2'").get();
		expect(row).toMatchObject({
			start_word: 5,
			start_char_in_word: 1,
			end_word: 6,
			end_char_in_word: 2,
		});
		expect((row as { updated_at: number }).updated_at).toBeGreaterThan(1);
		expect(movedHighlightIds([{ id: "h2", startWord: 5, endWord: 6 }]).size).toBe(0);
	});

	it("restamps a re-found highlight that lands on the snapped words with other char offsets", async () => {
		// "four" doubled: the revision drops the first copy, the one highlighted.
		await seed("One two three four four five six seven eight nine ten.");
		raw
			.prepare(
				"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, text, created_at, updated_at) VALUES ('h4', ?, 3, 0, 3, 4, 'four', 1, 1)",
			)
			.run(ID);
		const runs: EqualRun[] = [
			{ from: 0, to: 0, length: 3 },
			{ from: 4, to: 3, length: 7 },
		];
		expect(await intake({ content: REV1, maps: [runs] })).toBe(true);
		const row = raw.prepare("SELECT * FROM highlights WHERE id = 'h4'").get();
		expect(row).toMatchObject({
			start_word: 3,
			start_char_in_word: 0,
			end_word: 3,
			end_char_in_word: 4,
		});
		expect((row as { updated_at: number }).updated_at).toBeGreaterThan(1);
	});

	it("keeps a highlight whose text is gone where it snapped to, marked moved", async () => {
		await seed();
		raw.prepare("UPDATE highlights SET text = 'four five six' WHERE id = 'h'").run();
		await intake();
		const row = raw.prepare("SELECT start_word, end_word, updated_at FROM highlights").get();
		expect(row).toMatchObject({ start_word: 3, end_word: 9, updated_at: 1 });
		expect(movedHighlightIds([{ id: "h", startWord: 3, endWord: 9 }])).toEqual(new Set(["h"]));
		// Resized by the user afterwards: no longer the range the revision left it at.
		expect(movedHighlightIds([{ id: "h", startWord: 3, endWord: 4 }]).size).toBe(0);
	});
	it("keeps a highlight marked moved when a later revision only shifts it", async () => {
		await seed();
		raw
			.prepare(
				"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, text, created_at, updated_at) VALUES ('h3', ?, 5, 0, 6, 0, 'lost words', 1, 1)",
			)
			.run(ID);
		recordRefind([{ id: "h3", startWord: 5, endWord: 6 }], []);
		const prefixed = "Zero one two three four five six seven eight nine ten.";
		expect(await intake({ content: prefixed, maps: [[{ from: 0, to: 1, length: 10 }]] })).toBe(
			true,
		);
		expect(
			raw.prepare("SELECT start_word, end_word FROM highlights WHERE id = 'h3'").get(),
		).toEqual({ start_word: 6, end_word: 7 });
		expect(movedHighlightIds([{ id: "h3", startWord: 6, endWord: 7 }])).toEqual(new Set(["h3"]));
	});
	it("re-finds a pulled highlight the server snapped, or marks it moved", async () => {
		await seed();
		const insert = raw.prepare(
			"INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, text, created_at, updated_at) VALUES (?, ?, ?, 0, ?, 0, ?, 1, 1)",
		);
		insert.run("p-found", ID, 2, 2, "six seven");
		insert.run("p-gone", ID, 2, 2, "eleven twelve");
		await refindPulledHighlights(ID, ["p-found", "p-gone"]);
		const rows = raw
			.prepare(
				"SELECT id, start_word, end_word, updated_at FROM highlights WHERE id GLOB 'p-*' ORDER BY id",
			)
			.all() as { id: string; start_word: number; end_word: number; updated_at: number }[];
		expect(rows[0]).toMatchObject({ id: "p-found", start_word: 5, end_word: 6 });
		expect(rows[0]?.updated_at).toBeGreaterThan(1);
		expect(rows[1]).toMatchObject({ id: "p-gone", start_word: 2, end_word: 2, updated_at: 1 });
		expect(movedHighlightIds([{ id: "p-gone", startWord: 2, endWord: 2 }])).toEqual(
			new Set(["p-gone"]),
		);
	});
});

describe("taking in a text the device aligned itself", () => {
	const ownAlignment = () => {
		const aligned = alignTexts({ text: REV1 }, { text: REV2 });
		if (!aligned.ok) throw new Error(aligned.message);
		return [aligned.runs];
	};
	const deviceRow = (contentRev: number) =>
		raw
			.prepare(
				"INSERT INTO device_book_revisions (id, device_id, book_id, content_rev, word_index, maps) VALUES (?, 'esp', ?, ?, NULL, '[]')",
			)
			.run(`esp ${ID}`, ID, contentRev);

	it("replaces another text of the same revision, every anchor on the same words", async () => {
		await seed();
		expect(await intake({ toRev: 1, maps: ownAlignment(), aligned: true })).toBe(true);
		expect(await getBook(ID)).toMatchObject({
			contentRev: 1,
			contentHash: revisionContentHash(REV2, 1),
			wordPosition: 4,
		});
		expect((await getBookContent(ID))?.content).toBe(REV2);
		expect(raw.prepare("SELECT start_word, end_word FROM highlights").get()).toMatchObject({
			start_word: 3,
			end_word: 9,
		});
		expect(raw.prepare("SELECT word FROM bookmarks").get()).toMatchObject({ word: 3 });
		expect(raw.prepare("SELECT * FROM reading_sessions").get()).toMatchObject({
			start_word: 2,
			end_word: 8,
			furthest_word: 9,
		});
		expect(raw.prepare("SELECT start_word, plan_start_word FROM reading_goals").get()).toEqual({
			start_word: 4,
			plan_start_word: 9,
		});
	});

	it("takes one map over several revisions, a device row keeping a map per step", async () => {
		await seed();
		deviceRow(1);
		expect(await intake({ toRev: 3, maps: ownAlignment(), aligned: true })).toBe(true);
		expect(await getBook(ID)).toMatchObject({ contentRev: 3, wordPosition: 4 });
		const row = raw.prepare("SELECT maps FROM device_book_revisions").get() as { maps: string };
		const wordCount = WordIndex.build(REV2).wordCount;
		expect(JSON.parse(row.maps)).toEqual([
			...ownAlignment(),
			[{ from: 0, to: 0, length: wordCount }],
		]);
	});

	it("takes another text of the same revision while a device holds the book, the device's row stepping back one revision to keep its words mapped", async () => {
		await seed();
		deviceRow(1);
		expect(await intake({ toRev: 1, maps: ownAlignment(), aligned: true })).toBe(true);
		expect((await getBookContent(ID))?.content).toBe(REV2);
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 4 });
		expect(await getDeviceBookRevision("esp", ID)).toEqual({
			bookId: ID,
			contentRev: 0,
			wordIndex: WordIndex.build(REV1).serialize(),
			maps: ownAlignment(),
		});
	});

	it("appends another text of the same revision to a row already behind, one map more and one revision back", async () => {
		await seed();
		deviceRow(1);
		expect(await intake({ toRev: 2, maps: ownAlignment(), aligned: true })).toBe(true);
		const back = alignTexts({ text: REV2 }, { text: REV1 });
		if (!back.ok) throw new Error(back.message);
		expect(
			await intake({ fromRev: 2, toRev: 2, content: REV1, maps: [back.runs], aligned: true }),
		).toBe(true);
		const row = await getDeviceBookRevision("esp", ID);
		expect(row).toMatchObject({ contentRev: 0, wordIndex: WordIndex.build(REV1).serialize() });
		expect(row?.maps).toEqual([...ownAlignment(), back.runs]);
	});

	it("refuses an aligned intake that is not exactly one map", async () => {
		await seed();
		expect(await intake({ toRev: 3, maps: [RUNS, RUNS], aligned: true })).toBe(false);
		expect(await intake({ toRev: 1, maps: [], aligned: true })).toBe(false);
		expect((await getBookContent(ID))?.content).toBe(REV1);
	});
});
