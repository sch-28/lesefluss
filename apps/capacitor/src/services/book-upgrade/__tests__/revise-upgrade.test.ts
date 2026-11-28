// @vitest-environment node
import type { BookPayload } from "@lesefluss/book-import";
import {
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	parseBookMarkup,
	serializeBookMarkup,
	textOffset,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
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
const reparsed = vi.hoisted(() => ({ payload: null as unknown }));
vi.mock("@lesefluss/book-import", async (importOriginal) => ({
	...(await importOriginal<typeof import("@lesefluss/book-import")>()),
	runImportPipeline: vi.fn(async () => reparsed.payload),
}));
vi.mock("../../book-import/sources/read-file", () => ({
	readOriginalFile: vi.fn(async () => new ArrayBuffer(4)),
}));
vi.mock("../../book-import/store-images", () => ({
	storeBookImages: vi.fn(async () => 1),
	patchCachedAnchors: vi.fn(),
}));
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

const { BOOK_FORMAT_IMPORTER_VERSION, IMPORTER_VERSION } = await import("@lesefluss/book-import");
const {
	cachedMissingContentsOf,
	canReimport,
	findUpgradeTarget,
	missingContentsOf,
	rebuildContents,
	reimportBook,
	upgradeFromReimport,
	upgradeOnOpen,
	wantsUpgradeOnOpen,
} = await import("../index");
const { addBookWithContent, getBook, getBookContent, writeReaderPosition } = await import(
	"../../db/queries/books"
);
const { getDeviceBookRevision, recordDeviceBookRevision } = await import(
	"../../db/queries/device-book-revisions"
);
const { holdBookText } = await import("../../book-text-holds");
const { takeInBookRevision } = await import("../../db/queries/book-revision-intake");
const { pendingPositionKey } = await import("../../pending-position");
const { pushRevision } = await import("../../sync");
const { reportEvent } = await import("../../telemetry");
const { isNewReaderOn } = await import("../../reader-labs");

const PARAGRAPHS = [
	"It was a bright cold day in April and the clocks were striking thirteen while the wind blew dust along the empty street outside the old station.",
	"Winston slipped quickly through the glass doors of the building, though not quickly enough to keep a swirl of gritty dust from entering along with him.",
	"The hallway smelt of boiled cabbage and old rag mats, and at one end of it a coloured poster, too large for indoor display, had been tacked to the wall.",
];
/** What the v1 importer stored: a "#" heading line and the paragraphs. */
const LEGACY = ["# One", ...PARAGRAPHS].join("\n\n");
/** The same book from the book-format importer: the heading is markup, the text has no "#". */
const ORIGINAL = ["One", ...PARAGRAPHS].join("\n\n");

function markupOver(text: string): BookMarkup {
	const at = textOffset;
	let start = 0;
	const blocks = text.split("\n\n").map((para) => {
		const block = { kind: "paragraph" as const, start: at(start), end: at(start + para.length) };
		start += para.length + 2;
		return block;
	});
	const bright = text.indexOf("bright");
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: blocks.slice(1),
		marks: bright < 0 ? [] : [{ type: "em", start: at(bright), end: at(bright + "bright".length) }],
		headings: [{ level: 1, start: at(0), end: at(3) }],
		chapters: [{ title: "One", start: at(0) }],
		imageAnchors: [],
		pageBreaks: [],
	};
}

function payload(content: string, overrides: Partial<BookPayload> = {}): BookPayload {
	return {
		title: "Counting",
		fileFormat: "epub",
		content,
		markup: markupOver(content),
		original: null,
		...overrides,
	};
}

async function seed(
	id: string,
	content = LEGACY,
	overrides: Record<string, unknown> = {},
	columns: { chapters?: BookPayload["chapters"]; markup?: string } = {},
) {
	await addBookWithContent(
		{
			id,
			title: "Counting",
			fileFormat: "epub",
			filePath: `books/${id}.epub`,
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
		columns.chapters ?? null,
		null,
		null,
		columns.markup ?? null,
	);
	raw.exec(
		`UPDATE books SET word_position = 30, content_hash = 'h1', content_rev = 1 WHERE id = '${id}'`,
	);
	raw.exec(
		`INSERT INTO highlights (id, book_id, start_word, start_char_in_word, end_word, end_char_in_word, created_at, updated_at) VALUES ('${id}-h', '${id}', 12, 0, 15, 2, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('${id}-b', '${id}', 40, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, furthest_word, updated_at) VALUES ('${id}-s', '${id}', 'scroll', 1, 2, 1, 30, 0, 30, 30, 1)`,
	);
	raw.exec(
		`INSERT INTO reading_goals (id, book_id, mode, started_at, start_word, plan_start_date, plan_start_word, target_date, daily_percent, created_at, updated_at) VALUES ('${id}-g', '${id}', 'pace', 1, 20, '2026-01-01', 25, '2026-02-01', 1, 1, 1)`,
	);
}

/** Every word an anchor of the book points at, by the word's text, so a test reads what the reader sees. */
function anchoredWords(id: string, text: string, version: 1 | 2 = 1) {
	const index = WordIndex.build(text, version);
	const word = (n: number) => index.wordAt(n as never).word;
	const one = (sql: string) => raw.prepare(sql).get(id) as Record<string, number>;
	const position = one("SELECT word_position FROM books WHERE id = ?").word_position;
	const highlight = one("SELECT start_word, end_word FROM highlights WHERE book_id = ?");
	const bookmark = one("SELECT word FROM bookmarks WHERE book_id = ?").word;
	const session = one("SELECT start_word, end_word FROM reading_sessions WHERE book_id = ?");
	const goal = one("SELECT start_word, plan_start_word FROM reading_goals WHERE book_id = ?");
	return {
		position: word(position),
		highlight: [word(highlight.start_word), word(highlight.end_word)],
		bookmark: word(bookmark),
		session: [word(session.start_word), word(session.end_word)],
		goal: [word(goal.start_word), word(goal.plan_start_word)],
	};
}

const rowsOf = (id: string) => ({
	book: raw
		.prepare(
			"SELECT word_position, word_count, tokenizer_version, content_rev, content_hash FROM books WHERE id = ?",
		)
		.get(id),
	content: raw
		.prepare("SELECT content, word_index, chapters FROM book_content WHERE book_id = ?")
		.get(id),
	highlights: raw.prepare("SELECT * FROM highlights WHERE book_id = ?").all(id),
	bookmarks: raw.prepare("SELECT * FROM bookmarks WHERE book_id = ?").all(id),
	sessions: raw.prepare("SELECT * FROM reading_sessions WHERE book_id = ?").all(id),
	goals: raw.prepare("SELECT * FROM reading_goals WHERE book_id = ?").all(id),
});

const events = (type: string) =>
	vi
		.mocked(reportEvent)
		.mock.calls.filter(([t]) => t === type)
		.map(([, opts]) => (opts as { extra: Record<string, unknown> }).extra);

const DEVICE = "esp-1";

/** A position save the database never got: the reader's fallback, in revision `rev`'s words. */
function leavePending(id: string, word: number, rev: number) {
	stored.set(pendingPositionKey(id), JSON.stringify({ word, at: Date.now() + 60_000, rev }));
}

function pendingWord(id: string, text: string, version: 1 | 2 = 1) {
	const entry = JSON.parse(stored.get(pendingPositionKey(id)) ?? "null") as {
		word: number;
		rev: number;
	} | null;
	if (!entry) return null;
	return { word: WordIndex.build(text, version).wordAt(entry.word as never).word, rev: entry.rev };
}

beforeEach(() => {
	stored.clear();
	server.syncs = false;
	server.answer = null;
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM reading_sessions; DELETE FROM reading_goals; DELETE FROM device_book_revisions; DELETE FROM book_images; DELETE FROM book_content; DELETE FROM books;",
	);
	vi.mocked(reportEvent).mockClear();
	vi.mocked(pushRevision).mockClear();
});

describe("styling on open: the original's markup on the stored text", () => {
	async function openBook(id: string) {
		reparsed.payload = payload(ORIGINAL);
		return upgradeOnOpen({ id, filePath: `books/${id}.epub` });
	}

	it("stores the markup as an identity revision with the labs reader off: same words, every anchor where it was, no device re-send", async () => {
		expect(isNewReaderOn()).toBe(false);
		server.syncs = true;
		await seed("st1");
		await recordDeviceBookRevision(DEVICE, "st1", 1);
		const before = rowsOf("st1");

		const result = await openBook("st1");

		expect(result).toMatchObject({ outcome: "upgraded", path: "alignment" });
		const markup = parseBookMarkup((await getBookContent("st1"))?.markup ?? "", LEGACY);
		// "One" sits after the stored "# ", so the heading lands on the stored word.
		expect(markup?.headings).toEqual([{ level: 1, start: 2, end: 5 }]);
		const bright = LEGACY.indexOf("bright");
		expect(markup?.marks).toEqual([{ type: "em", start: bright, end: bright + 6 }]);

		const after = rowsOf("st1");
		expect(after.book).toEqual({ ...(before.book as object), content_rev: 2 });
		expect({ ...after, book: null }).toEqual({ ...before, book: null });
		expect(vi.mocked(pushRevision).mock.calls[0]?.[0]).toMatchObject({
			fromRev: 1,
			keepsText: true,
			content: LEGACY,
			contentHash: "h1",
		});
		// The device holds the words it held; it is at the new revision without a re-send.
		expect(await getDeviceBookRevision(DEVICE, "st1")).toMatchObject({ contentRev: 2, maps: [] });
		// The text is the old importer's still, so Upgrade book stays on offer.
		const upgraded = await getBook("st1");
		expect(upgraded?.importerVersion).toBe(IMPORTER_VERSION);
		expect(upgraded?.upgradeImporterVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
		expect(events("book_upgrade_styling")).toEqual([
			{ trigger: "open", path: "alignment", outcome: "styled" },
		]);
	});

	it("leaves a device two revisions behind on the words it holds, one identity step further", async () => {
		server.syncs = true;
		await seed("st7");
		raw.exec("UPDATE books SET content_rev = 2 WHERE id = 'st7'");
		await recordDeviceBookRevision(DEVICE, "st7", 1);
		const earlier = [{ from: 0, to: 0, length: 5 }];
		raw.exec(`UPDATE device_book_revisions SET maps = '${JSON.stringify([earlier])}'`);

		expect(await openBook("st7")).toMatchObject({ outcome: "upgraded" });

		expect((await getBook("st7"))?.contentRev).toBe(3);
		const device = await getDeviceBookRevision(DEVICE, "st7");
		expect(device?.contentRev).toBe(1);
		expect(device?.maps).toHaveLength(2);
		expect(device?.maps[0]).toEqual(earlier);
		const wordCount = (await getBook("st7"))?.wordCount ?? 0;
		expect(device?.maps[1]).toEqual([{ from: 0, to: 0, length: wordCount }]);
	});

	it("stores the markup while the reader holds the text: the words it counts stay the same", async () => {
		server.syncs = true;
		await seed("st6");
		const before = rowsOf("st6");
		leavePending("st6", 40, 1);
		const pendingBefore = pendingWord("st6", LEGACY);
		const release = holdBookText("st6");
		try {
			expect(await openBook("st6")).toMatchObject({ outcome: "upgraded" });
		} finally {
			release();
		}
		expect((await getBookContent("st6"))?.markup).not.toBeNull();
		expect(rowsOf("st6").highlights).toEqual(before.highlights);
		expect((rowsOf("st6").book as { word_position: number }).word_position).toBe(30);
		// The open reader read revision 1; its saves and its pending word still land.
		expect(pendingWord("st6", LEGACY)).toEqual({ word: pendingBefore?.word, rev: 2 });
		const saved = await writeReaderPosition("st6", {
			wordPosition: wordPos(35),
			lastRead: 5000,
			baseRev: 5000,
			contentRev: 1,
		});
		expect(saved.isWritten).toBe(true);
		expect((rowsOf("st6").book as { word_position: number }).word_position).toBe(35);
	});

	it("keeps the open reader's saves landing when a word-changing revision it holds back is refused", async () => {
		server.syncs = true;
		await seed("st8");
		const release = holdBookText("st8");
		try {
			expect(await openBook("st8")).toMatchObject({ outcome: "upgraded" });
			const taken = await takeInBookRevision({
				bookId: "st8",
				fromRev: 2,
				toRev: 3,
				content: "Other words entirely.",
				chapters: null,
				linkRanges: null,
				tokenizerVersion: 1,
				maps: [[{ from: 0, to: 0, length: 1 }]],
				claim: () => false,
			});
			expect(taken).toBe(false);
			const saved = await writeReaderPosition("st8", {
				wordPosition: wordPos(35),
				lastRead: 5000,
				baseRev: 5000,
				contentRev: 1,
			});
			expect(saved.isWritten).toBe(true);
			expect((rowsOf("st8").book as { word_position: number }).word_position).toBe(35);
		} finally {
			release();
		}
	});

	it("keeps a stored `# ` line a heading when the original's markup has none for it", async () => {
		await seed("st9");
		reparsed.payload = payload(ORIGINAL, { markup: { ...markupOver(ORIGINAL), headings: [] } });

		const result = await upgradeOnOpen({ id: "st9", filePath: "books/st9.epub" });

		expect(result).toMatchObject({ outcome: "upgraded" });
		const markup = parseBookMarkup((await getBookContent("st9"))?.markup ?? "", LEGACY);
		expect(markup?.headings).toEqual([{ level: 1, start: 2, end: 5 }]);
		expect((await getBookContent("st9"))?.content).toBe(LEGACY);
	});

	it("takes the fast path for an original with the stored text", async () => {
		await seed("st2", ORIGINAL);
		reparsed.payload = payload(ORIGINAL);
		const result = await upgradeOnOpen({ id: "st2", filePath: "books/st2.epub" });
		expect(result).toMatchObject({ outcome: "upgraded", path: "checksum" });
		expect(events("book_upgrade_styling")).toEqual([
			{ trigger: "open", path: "checksum", outcome: "styled" },
		]);
		// Unsynced: the book keeps its revision, its first upload carries the markup.
		expect((await getBook("st2"))?.contentRev).toBe(1);
		expect((await getBookContent("st2"))?.markup).not.toBeNull();
	});

	it("stores nothing and reports the path when the original is below the thresholds", async () => {
		await seed("st3");
		const before = rowsOf("st3");
		const other = Array.from({ length: 80 }, (_, i) => `different${i}`).join(" ");
		reparsed.payload = payload(other);

		const result = await upgradeOnOpen({ id: "st3", filePath: "books/st3.epub" });

		expect(result).toMatchObject({ outcome: "refused" });
		expect((await getBookContent("st3"))?.markup).toBeNull();
		expect(rowsOf("st3")).toEqual(before);
		expect(events("book_upgrade")).toEqual([
			expect.objectContaining({ trigger: "open", outcome: "refused", path: "alignment" }),
		]);
	});

	it("stores nothing and reports markup it cannot place", async () => {
		await seed("st4");
		const broken = markupOver(ORIGINAL);
		// A link without its target: the strict check refuses to store it.
		broken.marks = [{ type: "link", start: textOffset(5), end: textOffset(9) } as never];
		reparsed.payload = payload(ORIGINAL, { markup: broken });

		await upgradeOnOpen({ id: "st4", filePath: "books/st4.epub" });

		expect((await getBookContent("st4"))?.markup).toBeNull();
		expect(events("book_upgrade_styling")).toEqual([
			{ trigger: "open", path: "alignment", outcome: "unprojectable" },
		]);
	});

	const SHOWN_IMAGE = JSON.stringify([{ word: 0, key: "/k", alt: "" }]);

	it("is wanted with the labs reader off, and leaves the next open to retry when the account is full", async () => {
		await seed("st5");
		const content = await getBookContent("st5");
		const book = await getBook("st5");
		if (!content || !book) throw new Error("missing");
		expect(isNewReaderOn()).toBe(false);
		expect(wantsUpgradeOnOpen(book, { ...content, imageAnchors: SHOWN_IMAGE })).toBe(true);
		// A fixed-layout EPUB of pictures is a page book: no words to upgrade.
		const pageBook = { ...book, positionUnit: "page" as const };
		expect(wantsUpgradeOnOpen(pageBook, { ...content, imageAnchors: SHOWN_IMAGE })).toBe(false);
		expect(canReimport(pageBook)).toBe(false);
		expect(canReimport(book)).toBe(true);

		server.syncs = true;
		server.answer = { ok: false, reason: "quota" };
		await openBook("st5");
		expect((await getBookContent("st5"))?.markup).toBeNull();
		const after = await getBook("st5");
		if (!after) throw new Error("missing");
		expect(after.upgradeImporterVersion).toBe(IMPORTER_VERSION);
		expect(wantsUpgradeOnOpen(after, { ...content, imageAnchors: SHOWN_IMAGE })).toBe(true);
	});
});

describe("attaching a file to a book with markup but no images (a synced copy)", () => {
	const IMAGE = {
		key: "/i/a.png",
		mime: "image/png",
		dataUrl: "data:image/png;base64,QUJD",
		width: 1,
		height: 1,
		isLineArt: false,
	};
	const withImage = (): BookMarkup => ({
		...markupOver(ORIGINAL),
		imageAnchors: [{ at: textOffset(ORIGINAL.indexOf("Winston")), image: IMAGE.key, alt: "art" }],
	});
	const seedStyled = (id: string, filePath: string | null = null) =>
		seed(id, ORIGINAL, { filePath }, { markup: serializeBookMarkup(markupOver(ORIGINAL)) });
	async function attach(id: string, file: BookPayload) {
		const target = await findUpgradeTarget(file);
		if (target?.book.id !== id) throw new Error("no target");
		return upgradeFromReimport(target, file, { awaitBackgroundWork: true });
	}

	it("takes the file's markup with its images, keeping every word and anchor", async () => {
		await seedStyled("sa1");
		const before = rowsOf("sa1");
		const words = anchoredWords("sa1", ORIGINAL);

		const result = await attach("sa1", payload(ORIGINAL, { markup: withImage(), images: [IMAGE] }));

		expect(result).toMatchObject({ outcome: "upgraded", anchors: 1, images: 1 });
		const markup = parseBookMarkup((await getBookContent("sa1"))?.markup ?? "", ORIGINAL);
		// The image is stored by content hash, so its key is the hash, not the file's path.
		expect(markup?.imageAnchors).toEqual([
			{ at: ORIGINAL.indexOf("Winston"), image: expect.any(String), alt: "art" },
		]);
		expect(rowsOf("sa1")).toEqual(before);
		expect(anchoredWords("sa1", ORIGINAL)).toEqual(words);
	});

	it("keeps its markup when the file brings no images either", async () => {
		await seedStyled("sa2");
		await attach("sa2", payload(ORIGINAL));
		expect((await getBookContent("sa2"))?.markup).toBe(serializeBookMarkup(markupOver(ORIGINAL)));
		expect(events("book_upgrade_styling")).toEqual([]);
	});

	it("keeps its own markup when it already has images", async () => {
		await seed("sa4", ORIGINAL, { filePath: null }, { markup: serializeBookMarkup(withImage()) });
		const other = {
			...markupOver(ORIGINAL),
			imageAnchors: [{ at: textOffset(0), image: IMAGE.key }],
		};
		await attach("sa4", payload(ORIGINAL, { markup: other, images: [IMAGE] }));
		const markup = parseBookMarkup((await getBookContent("sa4"))?.markup ?? "", ORIGINAL);
		expect(markup?.imageAnchors.map((a) => a.at)).toEqual([ORIGINAL.indexOf("Winston")]);
		expect(events("book_upgrade_styling")).toEqual([]);
	});

	it("is not offered the file's markup on open, where the file is its own source", async () => {
		await seedStyled("sa3", "books/sa3.epub");
		const book = await getBook("sa3");
		const content = await getBookContent("sa3");
		if (!book || !content) throw new Error("missing");
		expect(wantsUpgradeOnOpen(book, content)).toBe(false);
	});
});

describe("Upgrade book: the original imported again as the next revision", () => {
	/** The new importer reads a word the old one lost. */
	const RECOVERED = ORIGINAL.replace("bright cold day", "bright cold sunny day");

	it("replaces the text and keeps every anchor on its word, through the server", async () => {
		server.syncs = true;
		await seed("re1");
		await recordDeviceBookRevision(DEVICE, "re1", 1);
		const words = anchoredWords("re1", LEGACY);
		leavePending("re1", 40, 1);
		reparsed.payload = payload(RECOVERED);
		const stages: string[] = [];

		const result = await reimportBook("re1", { onStage: (s) => stages.push(s) });

		expect(result).toEqual({
			ok: true,
			wordsBefore: WordIndex.build(LEGACY).wordCount,
			wordsAfter: WordIndex.build(RECOVERED).wordCount,
		});
		expect(stages).toEqual(["reading", "matching", "saving"]);
		expect((await getBookContent("re1"))?.content).toBe(RECOVERED);
		expect(anchoredWords("re1", RECOVERED, 2)).toEqual(words);
		expect(pendingWord("re1", RECOVERED, 2)).toEqual({ word: words.bookmark, rev: 2 });
		const book = await getBook("re1");
		expect(book).toMatchObject({
			contentRev: 2,
			wordCount: WordIndex.build(RECOVERED, 2).wordCount,
			tokenizerVersion: 2,
			importerVersion: BOOK_FORMAT_IMPORTER_VERSION,
			upgradeImporterVersion: BOOK_FORMAT_IMPORTER_VERSION,
		});
		expect(vi.mocked(pushRevision).mock.calls[0]?.[0]).toMatchObject({
			fromRev: 1,
			keepsText: false,
			content: RECOVERED,
		});
		// The device holds rev 1 still: it is caught up from its own words on its next connect.
		const device = await getDeviceBookRevision(DEVICE, "re1");
		expect(device).toMatchObject({ contentRev: 1, maps: [expect.any(Array)] });
		expect(device?.wordIndex).toEqual(WordIndex.build(LEGACY).serialize());
	});

	it("revises an unsynced book in place at its revision number", async () => {
		await seed("re2");
		const words = anchoredWords("re2", LEGACY);
		leavePending("re2", 40, 1);
		reparsed.payload = payload(RECOVERED);

		expect(await reimportBook("re2")).toMatchObject({ ok: true });
		// Same revision number, other words: an entry left in the old ones would open on the wrong word.
		expect(pendingWord("re2", RECOVERED, 2)).toEqual({ word: words.bookmark, rev: 1 });

		expect(vi.mocked(pushRevision)).not.toHaveBeenCalled();
		expect((await getBook("re2"))?.contentRev).toBe(1);
		expect(anchoredWords("re2", RECOVERED, 2)).toEqual(words);
	});

	it("brings back v1's dropped symbols as words with the position on its word", async () => {
		const legacy = `${LEGACY}\n\nThe sum a + b = c was chalked on the board by the door.`;
		const original = `${ORIGINAL}\n\nThe sum a + b = c was chalked on the board by the door.`;
		await seed("re3", legacy);
		const boardV1 = WordIndex.build(legacy, 1)
			.listEntries()
			.findIndex((e) => e.word === "board");
		raw.exec(`UPDATE books SET word_position = ${boardV1} WHERE id = 're3'`);
		reparsed.payload = payload(original);

		expect(await reimportBook("re3")).toMatchObject({ ok: true });

		const v2 = WordIndex.build(original, 2);
		const book = await getBook("re3");
		expect(book?.tokenizerVersion).toBe(2);
		expect(v2.wordAt(book?.wordPosition as never).word).toBe("board");
		expect(v2.listEntries().map((e) => e.word)).toEqual(expect.arrayContaining(["+", "="]));
	});

	it("keeps tokenizer v1 for an original the legacy importer reads, without markup", async () => {
		const legacy = `${LEGACY}\n\nThe sum a + b = c was chalked on the board by the door.`;
		const original = `${ORIGINAL}\n\nThe sum a + b = c was chalked on the board by the door.`;
		await seed("re3b", legacy);
		const words = anchoredWords("re3b", legacy);
		reparsed.payload = payload(original, { markup: undefined });

		expect(await reimportBook("re3b")).toMatchObject({ ok: true });

		expect(anchoredWords("re3b", original)).toEqual(words);
		const book = await getBook("re3b");
		expect(book?.tokenizerVersion).toBe(1);
		expect(book?.wordCount).toBe(WordIndex.build(original, 1).wordCount);
	});

	it("refuses a text too different and changes nothing", async () => {
		await seed("re4");
		const before = rowsOf("re4");
		reparsed.payload = payload(Array.from({ length: 80 }, (_, i) => `other${i}`).join(" "));

		expect(await reimportBook("re4")).toEqual({ ok: false, reason: "too-different" });
		expect(rowsOf("re4")).toEqual(before);
		expect(events("book_reimport")).toEqual([
			expect.objectContaining({ step: "matched", outcome: "too-different" }),
		]);
	});

	it("passes the server's refusal on and changes nothing", async () => {
		server.syncs = true;
		server.answer = { ok: false, reason: "shared-text" };
		await seed("re5");
		const before = rowsOf("re5");
		reparsed.payload = payload(RECOVERED);

		expect(await reimportBook("re5")).toEqual({ ok: false, reason: "shared-text" });
		expect(rowsOf("re5")).toEqual(before);
	});

	it("waits while the reader holds the book's text", async () => {
		await seed("re6");
		const before = rowsOf("re6");
		reparsed.payload = payload(RECOVERED);
		const release = holdBookText("re6");
		try {
			expect(await reimportBook("re6")).toEqual({ ok: false, reason: "reader-open" });
		} finally {
			release();
		}
		expect(rowsOf("re6")).toEqual(before);
		expect(await reimportBook("re6")).toMatchObject({ ok: true });
	});

	it("is the owner's only: a shared copy and a book without its original are refused", async () => {
		await seed("re7", LEGACY, { isCopy: true });
		expect(await reimportBook("re7")).toEqual({ ok: false, reason: "not-owner" });
		await seed("re8", LEGACY, { filePath: null });
		expect(await reimportBook("re8")).toEqual({ ok: false, reason: "no-original" });
	});
});

describe("Upgrade book on a current import: Contents rebuilt from the original (LESE-271)", () => {
	const byteOf = (text: string, at: number) => Buffer.byteLength(text.slice(0, at));
	const second = ORIGINAL.indexOf("Winston");
	/** What the importer before the Contents fix stored: the first chapter only. */
	const oldChapters = [{ title: "One", startByte: 0 }];
	const newChapters = [...oldChapters, { title: "Two", startByte: byteOf(ORIGINAL, second) }];
	const withTwo = (): BookMarkup => {
		const markup = markupOver(ORIGINAL);
		return {
			...markup,
			chapters: [...markup.chapters, { title: "Two", start: textOffset(second) }],
		};
	};

	async function seedCurrent(id: string) {
		await seed(
			id,
			ORIGINAL,
			{ importerVersion: BOOK_FORMAT_IMPORTER_VERSION, tokenizerVersion: 2 },
			{ chapters: oldChapters, markup: JSON.stringify(markupOver(ORIGINAL)) },
		);
		reparsed.payload = payload(ORIGINAL, { markup: withTwo(), chapters: newChapters });
	}

	it("adds the missing entry and leaves the text, position, highlights and every anchor byte for byte", async () => {
		server.syncs = true;
		await seedCurrent("co1");
		await recordDeviceBookRevision(DEVICE, "co1", 1);
		const before = rowsOf("co1");
		expect(await missingContentsOf("co1")).toBe(1);
		expect(cachedMissingContentsOf({ id: "co1", contentRev: 1 })).toBe(1);

		expect(await rebuildContents("co1")).toEqual({ ok: true, added: 1 });

		const after = rowsOf("co1");
		expect(after.book).toEqual({ ...(before.book as object), content_rev: 2 });
		expect(after.highlights).toEqual(before.highlights);
		expect(after.bookmarks).toEqual(before.bookmarks);
		expect(after.sessions).toEqual(before.sessions);
		expect(after.goals).toEqual(before.goals);
		const content = await getBookContent("co1");
		expect(content?.content).toBe(ORIGINAL);
		const twoAt = WordIndex.build(ORIGINAL, 2).wordAtOrAfter(byteOf(ORIGINAL, second));
		expect(JSON.parse(content?.chapters ?? "[]")).toEqual([
			{ title: "One", startWord: 0 },
			{ title: "Two", startWord: twoAt },
		]);
		expect(parseBookMarkup(content?.markup ?? "", ORIGINAL)?.chapters).toEqual(withTwo().chapters);
		expect(vi.mocked(pushRevision).mock.calls[0]?.[0]).toMatchObject({
			fromRev: 1,
			keepsText: true,
			content: ORIGINAL,
		});
		expect(await getDeviceBookRevision(DEVICE, "co1")).toMatchObject({ contentRev: 2, maps: [] });
		expect(cachedMissingContentsOf({ id: "co1", contentRev: 2 })).toBe(0);
		expect(await missingContentsOf("co1")).toBe(0);
	});

	it("without sync, keeps the words and anchors and counts nothing missing on the next visit", async () => {
		await seedCurrent("co5");
		const before = rowsOf("co5");
		expect(await missingContentsOf("co5")).toBe(1);

		expect(await rebuildContents("co5")).toEqual({ ok: true, added: 1 });

		const after = rowsOf("co5");
		expect(after.highlights).toEqual(before.highlights);
		expect(after.bookmarks).toEqual(before.bookmarks);
		const book = after.book as { content_rev: number; word_position: number };
		expect(book.word_position).toBe((before.book as { word_position: number }).word_position);
		expect(cachedMissingContentsOf({ id: "co5", contentRev: book.content_rev })).toBe(0);
		expect(pushRevision).not.toHaveBeenCalled();
	});

	it("writes nothing when the Contents already lists every entry of the original", async () => {
		await seedCurrent("co2");
		reparsed.payload = payload(ORIGINAL, { chapters: oldChapters });
		const before = rowsOf("co2");

		expect(await rebuildContents("co2")).toEqual({ ok: true, added: 0 });

		expect(rowsOf("co2")).toEqual(before);
		expect(pushRevision).not.toHaveBeenCalled();
		expect(cachedMissingContentsOf({ id: "co2", contentRev: 1 })).toBe(0);
	});

	it("is the owner's only, and needs the original", async () => {
		await seed("co3", ORIGINAL, { isCopy: true });
		expect(await rebuildContents("co3")).toEqual({ ok: false, reason: "not-owner" });
		await seed("co4", ORIGINAL, { filePath: null });
		expect(await rebuildContents("co4")).toEqual({ ok: false, reason: "no-original" });
	});

	it("remembers a lasting refusal, so the next visit re-reads no original", async () => {
		await seedCurrent("co6");
		reparsed.payload = payload("An entirely different book about other things.", {});
		expect(await missingContentsOf("co6")).toBe(0);
		expect(cachedMissingContentsOf({ id: "co6", contentRev: 1 })).toBe(0);
	});
});
