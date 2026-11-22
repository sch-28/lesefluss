// @vitest-environment node
import { revisionContentHash, WordIndex, wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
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
	removeItem: (k: string) => stored.delete(k),
});

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => "web" },
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: {} }));
vi.mock("@capacitor/preferences", () => {
	const store = new Map<string, string>();
	return {
		Preferences: {
			get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
			set: async ({ key, value }: { key: string; value: string }) => {
				store.set(key, value);
			},
			remove: async ({ key }: { key: string }) => {
				store.delete(key);
			},
		},
	};
});
vi.mock("../../telemetry", () => ({
	reportEvent: vi.fn(),
	errorMessage: (e: unknown) => String(e),
}));
vi.mock("../../query-client", () => ({
	queryClient: {
		setQueryData: vi.fn(),
		invalidateQueries: vi.fn(async () => {}),
		getQueryCache: () => ({ findAll: () => [], remove: vi.fn() }),
	},
}));
const server = vi.hoisted(() => ({
	syncs: false,
	answer: null as null | { ok: false; reason: string },
}));
vi.mock("../../sync/session", () => ({ isSyncReady: async () => server.syncs }));
// The server admits the revision as the next one; the device then takes it in at that number.
vi.mock("../../sync", async () => {
	const { takeInRevision } = await import("../../sync/revise");
	return {
		pushRevision: vi.fn(async (revise: import("../../sync/revise").BookRevise) => {
			if (server.answer) return server.answer;
			return (await takeInRevision(revise, revise.fromRev + 1))
				? { ok: true }
				: { ok: false, reason: "unknown" };
		}),
	};
});

const { IMPORTER_VERSION } = await import("@lesefluss/book-import");
const { canRetokenize, missingWordsOf, retokenizeBook } = await import("../index");
const { addBookWithContent, getBook, getBookContent, loadBookWordIndex, writeReaderPosition } =
	await import("../../db/queries/books");
const { getDeviceBookRevision, recordDeviceBookRevision } = await import(
	"../../db/queries/device-book-revisions"
);
const { holdBookText } = await import("../../book-text-holds");
const { pendingPositionKey } = await import("../../pending-position");
const { pushRevision } = await import("../../sync");
const { reportEvent } = await import("../../telemetry");

const PARAGRAPHS = [
	"It was a bright cold day in April and the clocks were striking thirteen while the wind blew dust along the empty street outside the old station.",
	"Winston slipped quickly through the glass doors of the building, though not quickly enough to keep a swirl of gritty dust from entering along with him.",
	"The hallway smelt of boiled cabbage and old rag mats, and at one end of it a coloured poster, too large for indoor display, had been tacked to the wall.",
];
/** Symbols, Cyrillic and ideographs before every anchor: version 1 counted none of them. */
const MIXED = [
	"# One",
	"The sum a + b = c & 100 % sat on the board in Москва and 東京 too.",
	...PARAGRAPHS,
].join("\n\n");
const PLAIN = ["# One", ...PARAGRAPHS].join("\n\n");

async function seed(id: string, content = MIXED, overrides: Record<string, unknown> = {}) {
	await addBookWithContent(
		{
			id,
			title: "Counting",
			fileFormat: "txt",
			filePath: null,
			size: Buffer.byteLength(content),
			isActive: false,
			addedAt: 1,
			updatedAt: 1,
			metadataUpdatedAt: 1,
			importerVersion: IMPORTER_VERSION,
			...overrides,
		},
		content,
		null,
		null,
		null,
		null,
	);
	raw.exec(
		`UPDATE book_content SET chapters = '[{"title":"One","startWord":0}]' WHERE book_id = '${id}'`,
	);
	raw.exec(
		`UPDATE books SET word_position = 30, content_hash = '${revisionContentHash(content, 1)}', content_rev = 1 WHERE id = '${id}'`,
	);
	raw.exec(
		`INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, created_at, updated_at) VALUES ('${id}-h', '${id}', 12, 0, 15, 2, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('${id}-b', '${id}', 40, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, furthest_word, updated_at) VALUES ('${id}-s', '${id}', 'scroll', 1, 2, 1, 30, 3, 30, 30, 1)`,
	);
}

/** Every word an anchor of the book points at, by the word's text, so a test reads what the reader sees. */
function anchoredWords(id: string, version: 1 | 2) {
	const index = WordIndex.build(MIXED, version);
	const word = (n: number) => index.wordAt(n as never).word;
	const one = (sql: string) => raw.prepare(sql).get(id) as Record<string, number>;
	const highlight = one("SELECT start_word, end_word FROM highlights WHERE book_id = ?");
	const session = one("SELECT start_word, end_word FROM reading_sessions WHERE book_id = ?");
	return {
		position: word(one("SELECT word_position FROM books WHERE id = ?").word_position),
		highlight: [word(highlight.start_word), word(highlight.end_word)],
		bookmark: word(one("SELECT word FROM bookmarks WHERE book_id = ?").word),
		session: [word(session.start_word), word(session.end_word)],
	};
}

const rowsOf = (id: string) => ({
	book: raw
		.prepare(
			"SELECT word_position, word_count, tokenizer_version, content_rev, content_hash FROM books WHERE id = ?",
		)
		.get(id),
	content: raw.prepare("SELECT content, chapters FROM book_content WHERE book_id = ?").get(id),
	highlights: raw.prepare("SELECT * FROM highlights WHERE book_id = ?").all(id),
	bookmarks: raw.prepare("SELECT * FROM bookmarks WHERE book_id = ?").all(id),
	sessions: raw.prepare("SELECT * FROM reading_sessions WHERE book_id = ?").all(id),
});

function leavePending(id: string, word: number, rev: number) {
	stored.set(pendingPositionKey(id), JSON.stringify({ word, at: Date.now() + 60_000, rev }));
}

function pendingWord(id: string, version: 1 | 2) {
	const entry = JSON.parse(stored.get(pendingPositionKey(id)) ?? "null") as {
		word: number;
		rev: number;
	} | null;
	if (!entry) return null;
	return { word: WordIndex.build(MIXED, version).wordAt(entry.word as never).word, rev: entry.rev };
}

async function bookOf(id: string) {
	const book = await getBook(id);
	if (!book) throw new Error(`${id} not seeded`);
	return book;
}

const DEVICE = "esp-1";
// The heading's "#" is a version 2 word but no dropped one: the reader hides it.
const MISSING = WordIndex.build(MIXED, 2).wordCount - WordIndex.build(MIXED, 1).wordCount - 1;

beforeEach(() => {
	stored.clear();
	server.syncs = false;
	server.answer = null;
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM reading_sessions; DELETE FROM reading_goals; DELETE FROM device_book_revisions; DELETE FROM book_content; DELETE FROM books;",
	);
	vi.mocked(reportEvent).mockClear();
	vi.mocked(pushRevision).mockClear();
});

describe("missing words: what version 1 dropped from the stored text", () => {
	it("counts the dropped symbols and letters, and nothing for a plain text", async () => {
		await seed("mw1");
		await seed("mw2", PLAIN);
		const one = await bookOf("mw1");
		const two = await bookOf("mw2");

		expect(MISSING).toBeGreaterThan(5);
		expect(await missingWordsOf(one, MIXED)).toBe(MISSING);
		expect(await missingWordsOf(two, PLAIN)).toBe(0);
	});

	it("only counts: the book, its anchors and its revision stay as they were", async () => {
		await seed("mw3");
		const before = rowsOf("mw3");

		await missingWordsOf(await bookOf("mw3"), MIXED);

		expect(rowsOf("mw3")).toEqual(before);
		expect(vi.mocked(pushRevision)).not.toHaveBeenCalled();
	});

	it("remembers the count for the text it counted, and counts a new text again", async () => {
		await seed("mw4");
		const book = await bookOf("mw4");
		expect(await missingWordsOf(book, MIXED)).toBe(MISSING);
		// The cached count answers without reading the text.
		expect(await missingWordsOf(book, "")).toBe(MISSING);
		expect(await missingWordsOf({ ...book, contentRev: 2 }, PLAIN)).toBe(0);
	});

	it("is checked on the owner's own version 1 book only", () => {
		const own = { isCopy: false, deleted: false, tokenizerVersion: 1, seriesId: null };
		expect(canRetokenize(own)).toBe(true);
		expect(canRetokenize({ ...own, isCopy: true })).toBe(false);
		expect(canRetokenize({ ...own, tokenizerVersion: 2 })).toBe(false);
		expect(canRetokenize({ ...own, seriesId: "s1" })).toBe(false);
		expect(canRetokenize({ ...own, deleted: true })).toBe(false);
	});
});

describe("adding the missing words: the stored text counted again as version 2", () => {
	it("revises through the server with every anchor on its word, the device caught up from its own words", async () => {
		server.syncs = true;
		await seed("rt1");
		await recordDeviceBookRevision(DEVICE, "rt1", 1);
		const words = anchoredWords("rt1", 1);
		leavePending("rt1", 40, 1);
		const stages: string[] = [];

		const result = await retokenizeBook("rt1", { onStage: (s) => stages.push(s) });

		expect(result).toEqual({ ok: true, missingBefore: MISSING });
		expect(stages).toEqual(["counting", "saving"]);
		expect(anchoredWords("rt1", 2)).toEqual(words);
		expect(pendingWord("rt1", 2)).toEqual({ word: words.bookmark, rev: 2 });
		expect(await getBook("rt1")).toMatchObject({
			contentRev: 2,
			tokenizerVersion: 2,
			wordCount: WordIndex.build(MIXED, 2).wordCount,
			contentHash: revisionContentHash(MIXED, 2),
		});
		const content = await getBookContent("rt1");
		expect(content?.content).toBe(MIXED);
		expect(vi.mocked(pushRevision).mock.calls[0]?.[0]).toMatchObject({
			fromRev: 1,
			keepsText: false,
			tokenizerVersion: 2,
			content: MIXED,
		});
		const device = await getDeviceBookRevision(DEVICE, "rt1");
		expect(device).toMatchObject({ contentRev: 1, maps: [expect.any(Array)] });
		expect(device?.wordIndex).toEqual(WordIndex.build(MIXED, 1).serialize());
		const shown = (await loadBookWordIndex("rt1"))?.listEntries().map((e) => e.word);
		expect(shown).toEqual(expect.arrayContaining(["+", "=", "&", "Москва", "東"]));
	});

	it("revises a signed-out book at its revision number, its anchors on their words", async () => {
		await seed("rt2");
		const words = anchoredWords("rt2", 1);
		leavePending("rt2", 40, 1);

		expect(await retokenizeBook("rt2")).toEqual({ ok: true, missingBefore: MISSING });

		expect(vi.mocked(pushRevision)).not.toHaveBeenCalled();
		expect(await getBook("rt2")).toMatchObject({ contentRev: 1, tokenizerVersion: 2 });
		expect(anchoredWords("rt2", 2)).toEqual(words);
		expect(pendingWord("rt2", 2)).toEqual({ word: words.bookmark, rev: 1 });
	});

	it("waits while the reader is open on the book, and its saves keep landing on their words", async () => {
		await seed("rt3");
		const before = rowsOf("rt3");
		const release = holdBookText("rt3");
		try {
			expect(await retokenizeBook("rt3")).toEqual({ ok: false, reason: "reader-open" });
			expect(rowsOf("rt3")).toEqual(before);
			const saved = await writeReaderPosition("rt3", {
				wordPosition: wordPos(35),
				lastRead: 5000,
				baseRev: 5000,
				contentRev: 1,
			});
			expect(saved.isWritten).toBe(true);
		} finally {
			release();
		}
		const words = anchoredWords("rt3", 1);

		expect(await retokenizeBook("rt3")).toMatchObject({ ok: true });

		expect(anchoredWords("rt3", 2)).toEqual(words);
	});

	it("drops a late save of a reader that read version 1 once the book is version 2", async () => {
		server.syncs = true;
		await seed("rt4");
		const words = anchoredWords("rt4", 1);
		expect(await retokenizeBook("rt4")).toMatchObject({ ok: true });

		const late = await writeReaderPosition("rt4", {
			wordPosition: wordPos(35),
			lastRead: 9000,
			baseRev: 9000,
			contentRev: 1,
		});

		expect(late.isWritten).toBe(false);
		expect(anchoredWords("rt4", 2).position).toBe(words.position);
	});

	it("moves chapter starts onto their words", async () => {
		await seed("rt5");
		const v1 = WordIndex.build(MIXED, 1);
		const v2 = WordIndex.build(MIXED, 2);
		const boardV1 = v1.listEntries().findIndex((e) => e.word === "board");
		raw.exec(
			`UPDATE book_content SET chapters = '${JSON.stringify([
				{ title: "One", startWord: 0 },
				{ title: "Board", startWord: boardV1 },
			])}' WHERE book_id = 'rt5'`,
		);

		expect(await retokenizeBook("rt5")).toMatchObject({ ok: true });

		const chapters = JSON.parse((await getBookContent("rt5"))?.chapters ?? "[]") as {
			startWord: number;
		}[];
		expect(v2.wordAt(chapters[1]?.startWord as never).word).toBe("board");
		expect(v2.wordAt(chapters[0]?.startWord as never).word).toBe("One");
	});

	it("moves a start floored onto the word before its heading onto the heading's word", async () => {
		const text = ["Prologue & its text ends here.", "# One", ...PARAGRAPHS].join("\n\n");
		await seed("rt5b", text);
		const floored = WordIndex.build(text, 1)
			.listEntries()
			.findIndex((e) => e.word === "here.");
		raw.exec(
			`UPDATE book_content SET chapters = '${JSON.stringify([
				{ title: "Prologue", startWord: 0 },
				{ title: "One", startWord: floored },
			])}' WHERE book_id = 'rt5b'`,
		);

		expect(await retokenizeBook("rt5b")).toMatchObject({ ok: true });

		const v2 = WordIndex.build(text, 2);
		const chapters = JSON.parse((await getBookContent("rt5b"))?.chapters ?? "[]") as {
			startWord: number;
		}[];
		expect(chapters.map((c) => v2.wordAt(c.startWord as never).word)).toEqual(["Prologue", "One"]);
	});

	it("leaves byte-offset chapters of an old import as they were", async () => {
		await seed("rt5c");
		const legacy = JSON.stringify([
			{ title: "One", startWord: 0 },
			{ title: "Two", startWord: 4000 },
		]);
		raw.exec(`UPDATE book_content SET chapters = '${legacy}' WHERE book_id = 'rt5c'`);

		expect(await retokenizeBook("rt5c")).toMatchObject({ ok: true });

		expect((await getBookContent("rt5c"))?.chapters).toBe(legacy);
	});

	it("moves link ranges onto their words", async () => {
		await seed("rt5d");
		const v1 = WordIndex.build(MIXED, 1).listEntries();
		const v2 = WordIndex.build(MIXED, 2);
		const from = v1.findIndex((e) => e.word === "board");
		const to = v1.findIndex((e) => e.word === "too.");
		raw.exec(
			`UPDATE book_content SET link_ranges = '${JSON.stringify([
				{ href: "https://example.org", startWord: from, endWord: to },
			])}' WHERE book_id = 'rt5d'`,
		);

		expect(await retokenizeBook("rt5d")).toMatchObject({ ok: true });

		const [link] = JSON.parse((await getBookContent("rt5d"))?.linkRanges ?? "[]") as {
			startWord: number;
			endWord: number;
		}[];
		expect([link?.startWord, link?.endWord].map((w) => v2.wordAt(w as never).word)).toEqual([
			"board",
			"too.",
		]);
	});

	it("refuses anyone but the owner, a serial chapter, a version 2 book and a text without missing words", async () => {
		await seed("rt6", MIXED, { isCopy: true });
		await seed("rt7", MIXED, { seriesId: "series-1" });
		await seed("rt8", MIXED, { tokenizerVersion: 2 });
		await seed("rt9", PLAIN);
		const before = ["rt6", "rt7", "rt8", "rt9"].map(rowsOf);

		expect(await retokenizeBook("rt6")).toEqual({ ok: false, reason: "not-owner" });
		expect(await retokenizeBook("rt7")).toEqual({ ok: false, reason: "not-eligible" });
		expect(await retokenizeBook("rt8")).toEqual({ ok: false, reason: "not-eligible" });
		expect(await retokenizeBook("rt9")).toEqual({ ok: false, reason: "not-eligible" });

		expect(["rt6", "rt7", "rt8", "rt9"].map(rowsOf)).toEqual(before);
		expect(vi.mocked(pushRevision)).not.toHaveBeenCalled();
	});

	it("refuses a map the server would not take for its text, and changes nothing", async () => {
		const dense = "Let x = i + y, then ".repeat(2000);
		await seed("rt8", dense);
		const before = rowsOf("rt8");

		expect(await retokenizeBook("rt8")).toEqual({ ok: false, reason: "too-many-changes" });

		expect(rowsOf("rt8")).toEqual(before);
		expect(vi.mocked(pushRevision)).not.toHaveBeenCalled();
	});

	it("passes the server's refusal on and changes nothing", async () => {
		server.syncs = true;
		server.answer = { ok: false, reason: "shared-text" };
		await seed("rt10");
		const before = rowsOf("rt10");

		expect(await retokenizeBook("rt10")).toEqual({ ok: false, reason: "shared-text" });
		expect(rowsOf("rt10")).toEqual(before);
	});
});
