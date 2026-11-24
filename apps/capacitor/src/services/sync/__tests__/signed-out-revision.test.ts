// @vitest-environment node
import {
	alignTexts,
	type EqualRun,
	FIRST_CONTENT_REV,
	MAX_SYNCED_CONTENT_BYTES,
	parseHaveRevs,
	revisionContentHash,
	SERVER_SYNC_CAPABILITIES,
	SYNC_HAVE_REVS_HEADER,
	type SyncPayload,
	type SyncResponse,
	utf8ByteLength,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

// A device signed out upgrades a book the account holds, reads on and marks a
// passage in the new text, then signs in: the book must stay on the new text
// and every anchor on the words it was made on.

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
	writeTransaction: <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
}));
// A refused revision schedules a pull; it runs before the database closes.
afterAll(async () => {
	await new Promise((resolve) => setTimeout(resolve, 50));
	close();
});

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
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.app", syncAuthClient: null }));
const signedIn = vi.hoisted(() => ({ current: false }));
vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => signedIn.current),
	hasAdoptedServerSettings: vi.fn(async () => true),
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));

const server = vi.hoisted(() => ({
	handle: (_path: string, _options?: { body?: string; headers?: unknown }): unknown => ({}),
}));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (path: string, options?: { body?: string; headers?: unknown }) =>
		Response.json(server.handle(path, options)),
	),
}));

const { fullSync } = await import("../index");
const { reviseBook } = await import("../../book-upgrade/revise");
const { retokenizeBook } = await import("../../book-upgrade/retokenize");
const { holdBookText } = await import("../../book-text-holds");
const { recordServerTime } = await import("../server-clock");
const { addServerBookWithContent, getBook, getBookContent, writeReaderPosition } = await import(
	"../../db/queries/books"
);
const { addHighlight } = await import("../../db/queries/highlights");
const { addBookmark } = await import("../../db/queries/bookmarks");
const { forgetLocalRevision, localRevisions, _resetLocalRevisionsForTests } = await import(
	"../local-revisions"
);
const { queries } = await import("../../db/queries");
const { Preferences } = await import("@capacitor/preferences");
const { SESSIONS_PUSHED_KEY } = await import("../session");

recordServerTime({ serverTime: Date.now(), sentAt: Date.now(), receivedAt: Date.now() });

const ID = "5ade0b01";
const OLD = "One two three four five six seven eight nine ten.";
// "four" is gone, "new words" came in before "eight".
const NEW = "One two three five six seven new words eight nine ten.";
// Between the two: "four" gone, nothing new yet.
const MID = "One two three five six seven eight nine ten.";

async function seed() {
	await addServerBookWithContent(
		{
			id: ID,
			title: "Counting",
			fileFormat: "txt",
			size: OLD.length,
			wordPosition: wordPos(5),
			wordCount: WordIndex.build(OLD).wordCount,
			isActive: false,
			addedAt: 1,
			updatedAt: 1,
			metadataUpdatedAt: 1,
		},
		OLD,
		null,
		null,
		null,
	);
}

/**
 * The account as /api/sync keeps it: a held book comes with its text only
 * when the device names a revision by a hash the account has not recorded
 * for it, or holds an older revision than the account's.
 */
type AccountBook = {
	texts: string[];
	/** Each revision's tokenizer version, 1 where not given. */
	versions?: number[];
	maps: EqualRun[][];
	wordPosition: number;
	withheld?: boolean;
	noText?: boolean;
	updatedAt?: number;
};
const account = new Map<string, AccountBook>();
const pushes: SyncPayload[] = [];
let refuseRevisions = false;
let checkLater = 0;
// A server before LESE-109.4 reads no hash at the first revision.
let ignoresFirstRevHashes = false;
let pushFailures = 0;

const hashOf = (text: string) => revisionContentHash(text, 1);
const versionAt = (b: AccountBook, rev: number) => b.versions?.[rev - 1] ?? 1;

function pull(headers: Headers): SyncResponse {
	const have = new Set((headers.get("X-Sync-Have") ?? "").split(",").filter(Boolean));
	const haveRevs = parseHaveRevs(headers.get(SYNC_HAVE_REVS_HEADER));
	if (ignoresFirstRevHashes) {
		for (const [id, named] of haveRevs) if (named.rev === FIRST_CONTENT_REV) haveRevs.delete(id);
	}
	const listed = [...account].filter(([, b]) => !b.withheld);
	const books = listed.map(([bookId, b]) => {
		const rev = b.texts.length;
		let textRev = 1;
		for (let r = 2; r <= rev; r++) {
			if (b.texts[r - 1] !== b.texts[r - 2] || versionAt(b, r) !== versionAt(b, r - 1)) textRev = r;
		}
		const text = b.texts[rev - 1] as string;
		const title = bookId === ID ? "Counting" : bookId;
		const named = haveRevs.get(bookId);
		const fromRev = named?.rev ?? FIRST_CONTENT_REV;
		// No hash is recorded for a first revision: every one named counts as another text.
		const foreign =
			!b.noText &&
			!!named?.hash &&
			named.rev <= rev &&
			(named.rev === FIRST_CONTENT_REV ||
				!revisionContentHash(b.texts[named.rev - 1] as string, versionAt(b, named.rev)).startsWith(
					named.hash,
				));
		const catchUp = have.has(bookId) && !foreign && fromRev < textRev;
		const sendsText = !b.noText && (!have.has(bookId) || foreign || catchUp);
		return {
			bookId,
			title,
			author: null,
			fileSize: text.length,
			wordCount: WordIndex.build(text, versionAt(b, rev) as 1 | 2).wordCount,
			tokenizerVersion: versionAt(b, rev),
			wordPosition: b.wordPosition,
			contentRev: rev,
			textRev,
			chapterStatus: "fetched" as const,
			deleted: false,
			updatedAt: b.updatedAt ?? 1,
			...(sendsText ? { content: text } : {}),
			...(catchUp
				? {
						revisionMaps: b.maps
							.slice(fromRev - 1)
							.map((runs, i) => ({ fromRev: fromRev + i, runs })),
					}
				: {}),
		};
	});
	return {
		books,
		contentBookIds: [...account].filter(([, b]) => !b.noText).map(([id]) => id),
		withheldBookIds: [...account].filter(([, b]) => b.withheld).map(([id]) => id),
		settings: null,
		highlights: [],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
	} as unknown as SyncResponse;
}

function push(payload: SyncPayload) {
	pushes.push(payload);
	if (pushFailures > 0) {
		pushFailures--;
		throw new Error("offline");
	}
	const admittedRevisions: { bookId: string; contentRev: number }[] = [];
	const refusedRevisions: { bookId: string; reason: string }[] = [];
	for (const entry of payload.books) {
		const held = account.get(entry.bookId);
		if (!held) {
			if (entry.content) {
				account.set(entry.bookId, {
					texts: [entry.content],
					maps: [],
					wordPosition: entry.wordPosition ?? 0,
				});
			}
			continue;
		}
		if (entry.revisionMap && checkLater > 0) {
			checkLater--;
			refusedRevisions.push({ bookId: entry.bookId, reason: "check-later" });
			continue;
		}
		if (entry.revisionMap) {
			const next = !refuseRevisions && entry.revisionMap.fromRev === held.texts.length;
			if (next && entry.content) {
				held.versions = [
					...held.texts.map((_, i) => versionAt(held, i + 1)),
					entry.tokenizerVersion ?? 1,
				];
				held.texts.push(entry.content);
				held.maps.push(entry.revisionMap.runs);
				admittedRevisions.push({ bookId: entry.bookId, contentRev: held.texts.length });
			} else {
				refusedRevisions.push({ bookId: entry.bookId, reason: "revision-taken" });
				continue;
			}
		}
		if (entry.contentRev === held.texts.length)
			held.wordPosition = entry.wordPosition ?? held.wordPosition;
	}
	return { books: [], settingsUpdatedAt: null, admittedRevisions, refusedRevisions };
}

server.handle = (_path, options) =>
	options?.body
		? push(JSON.parse(options.body))
		: pull(new Headers(options?.headers as HeadersInit | undefined));

function runsBetween(from: string, to: string): EqualRun[] {
	const aligned = alignTexts({ text: from }, { text: to });
	if (!aligned.ok) throw new Error(aligned.message);
	return aligned.runs;
}

async function revise(from: string, to: string) {
	const book = await getBook(ID);
	if (!book) throw new Error("not seeded");
	const result = await reviseBook({
		bookId: ID,
		fromRev: book.contentRev,
		content: to,
		markup: null,
		chapters: null,
		linkRanges: null,
		tokenizerVersion: 1,
		wordCount: WordIndex.build(to).wordCount,
		size: utf8ByteLength(to),
		contentHash: hashOf(to),
		runs: runsBetween(from, to),
		keepsText: false,
		importerVersion: 2,
	});
	expect(result).toEqual({ ok: true });
}

/** Reading on to "new" and marking "new words" in NEW. */
async function readOnAndMark() {
	const book = await getBook(ID);
	if (!book) throw new Error("not seeded");
	const read = await writeReaderPosition(ID, {
		wordPosition: wordPos(6),
		lastRead: Date.now(),
		baseRev: book.updatedAt,
		contentRev: book.contentRev,
	});
	expect(read.isWritten).toBe(true);
	await addHighlight({
		id: "h-new",
		bookId: ID,
		startWord: wordPos(6),
		startCharInWord: 0,
		endWord: wordPos(7),
		endCharInWord: 5,
		color: "yellow",
		note: null,
		text: "new words",
		createdAt: Date.now(),
		updatedAt: Date.now(),
	});
}

async function upgradeSignedOut() {
	signedIn.current = false;
	await revise(OLD, NEW);
	await readOnAndMark();
}

const highlightRow = () =>
	raw.prepare("SELECT start_word, end_word FROM highlights WHERE id = 'h-new'").get();

const entriesOf = (bookId: string) =>
	pushes.flatMap((p) => p.books.filter((b) => b.bookId === bookId));

beforeEach(async () => {
	raw.exec(
		"DELETE FROM highlights; DELETE FROM reading_sessions; DELETE FROM book_content; DELETE FROM books;",
	);
	await Preferences.remove({ key: SESSIONS_PUSHED_KEY });
	await forgetLocalRevision("b2");
	await forgetLocalRevision(ID);
	_resetLocalRevisionsForTests();
	await seed();
	account.clear();
	account.set(ID, { texts: [OLD], maps: [], wordPosition: 5 });
	pushes.length = 0;
	refuseRevisions = false;
	checkLater = 0;
	ignoresFirstRevHashes = false;
	pushFailures = 0;
});

describe("a book upgraded while signed out, then signed in", () => {
	it("pushes the upgrade as the next revision and keeps the text and every anchor", async () => {
		await upgradeSignedOut();
		signedIn.current = true;
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect((await getBookContent(ID))?.content).toBe(NEW);
		expect(highlightRow()).toEqual({ start_word: 6, end_word: 7 });
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		expect(account.get(ID)?.wordPosition).toBe(6);
		const pushed = pushes.at(-1)?.highlights?.find((h) => h.highlightId === "h-new");
		expect(pushed).toMatchObject({ startWord: 6, endWord: 7 });
		for (const entry of entriesOf(ID)) expect(entry.contentRev).toBe(2);
	});

	it("never sends the new text's words as the old revision's, even with the reader open", async () => {
		await upgradeSignedOut();
		const release = holdBookText(ID);
		signedIn.current = true;
		await fullSync();
		release();

		for (const entry of entriesOf(ID)) expect(entry.contentRev).toBe(2);
		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		const book = await getBook(ID);
		const save = await writeReaderPosition(ID, {
			wordPosition: wordPos(7),
			lastRead: Date.now(),
			baseRev: book?.updatedAt ?? 0,
			contentRev: 1,
		});
		expect(save.isWritten).toBe(true);
	});

	it("takes the account's copy of its own upgrade in without moving an anchor again", async () => {
		await upgradeSignedOut();
		account.set(ID, { texts: [OLD, NEW], maps: [runsBetween(OLD, NEW)], wordPosition: 6 });
		signedIn.current = true;
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect((await getBookContent(ID))?.content).toBe(NEW);
		expect(highlightRow()).toEqual({ start_word: 6, end_word: 7 });
		expect(account.get(ID)?.texts).toHaveLength(2);
	});

	it("falls back to aligning with the account's text when the server refuses the upgrade", async () => {
		await upgradeSignedOut();
		signedIn.current = true;
		refuseRevisions = true;
		await fullSync();
		expect((await getBook(ID))?.contentRev).toBe(1);
		expect(account.get(ID)?.texts).toEqual([OLD]);

		await fullSync();
		// "new words" is not in the account's text: the position and the mark go to its neighbours.
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 6 });
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect(highlightRow()).toEqual({ start_word: 7, end_word: 7 });
		expect(account.get(ID)?.texts).toEqual([OLD]);
		expect((await localRevisions()).has(ID)).toBe(false);
	});

	it("aligns to the account's text when another device upgraded it twice meanwhile", async () => {
		await upgradeSignedOut();
		const once = "One two three four five six seven eight nine ten eleven.";
		const twice = `Zero ${once.toLowerCase()}`;
		account.set(ID, {
			texts: [OLD, once, twice],
			maps: [runsBetween(OLD, once), runsBetween(once, twice)],
			wordPosition: 5,
		});
		signedIn.current = true;
		await fullSync();

		// "seven" is word 7 of the account's text, "eight" word 8.
		expect(await getBook(ID)).toMatchObject({ contentRev: 3, wordPosition: 7 });
		expect((await getBookContent(ID))?.content).toBe(twice);
		expect(highlightRow()).toEqual({ start_word: 8, end_word: 8 });
		expect(account.get(ID)?.texts).toEqual([OLD, once, twice]);
		expect((await localRevisions()).has(ID)).toBe(false);
	});

	it("uploads the upgraded text as the book when the account does not hold it", async () => {
		await upgradeSignedOut();
		account.clear();
		signedIn.current = true;
		await fullSync();

		const entry = entriesOf(ID).at(-1);
		expect(entry).toMatchObject({ contentRev: 1, content: NEW, wordPosition: 6 });
		expect(entry?.revisionMap).toBeUndefined();
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 6 });
	});

	it("pushes an upgrade of a book already past its first revision as the one after", async () => {
		signedIn.current = true;
		await revise(OLD, MID);
		expect(account.get(ID)?.texts).toEqual([OLD, MID]);
		expect((await getBook(ID))?.contentRev).toBe(2);
		pushes.length = 0;

		signedIn.current = false;
		await revise(MID, NEW);
		await readOnAndMark();
		signedIn.current = true;
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 3, wordPosition: 6 });
		expect(account.get(ID)?.texts).toEqual([OLD, MID, NEW]);
		expect(highlightRow()).toEqual({ start_word: 6, end_word: 7 });
		for (const entry of entriesOf(ID)) expect(entry.contentRev).toBe(3);
	});

	it("pushes two upgrades made before sign-in as one revision from the account's text", async () => {
		signedIn.current = false;
		await revise(OLD, MID);
		await revise(MID, NEW);
		await readOnAndMark();
		signedIn.current = true;
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		// "eight" is word 7 of OLD and word 8 of NEW: the map leads from the account's text.
		const map = account.get(ID)?.maps[0] ?? [];
		expect(map.some((r) => r.from <= 7 && 7 < r.from + r.length && r.to + (7 - r.from) === 8)).toBe(
			true,
		);
	});

	it("still pushes the upgrade after a restart between the pull and the push", async () => {
		await upgradeSignedOut();
		signedIn.current = true;
		pushFailures = 1;
		await fullSync().catch(() => {});
		_resetLocalRevisionsForTests();
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		for (const entry of entriesOf(ID)) expect(entry.contentRev).toBe(2);
	});

	it("leaves an upgrade undone before sign-in at the account's revision", async () => {
		signedIn.current = false;
		await revise(OLD, NEW);
		await revise(NEW, OLD);
		signedIn.current = true;
		await fullSync();

		expect(await getBook(ID)).toMatchObject({ contentRev: 1 });
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect(account.get(ID)?.texts).toEqual([OLD]);
		for (const entry of entriesOf(ID)) expect(entry.revisionMap).toBeUndefined();
	});

	it("leaves the text alone when the upgrade cannot be recorded for the account", async () => {
		signedIn.current = false;
		const spy = vi.spyOn(Preferences, "set").mockRejectedValueOnce(new Error("quota"));
		const book = await getBook(ID);
		const result = await reviseBook({
			bookId: ID,
			fromRev: 1,
			content: NEW,
			markup: null,
			chapters: null,
			linkRanges: null,
			tokenizerVersion: 1,
			wordCount: WordIndex.build(NEW).wordCount,
			size: utf8ByteLength(NEW),
			contentHash: hashOf(NEW),
			runs: runsBetween(OLD, NEW),
			keepsText: false,
			importerVersion: 2,
		});
		spy.mockRestore();

		expect(result).toEqual({ ok: false, reason: "unknown" });
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect(await getBook(ID)).toMatchObject({ wordPosition: book?.wordPosition, contentRev: 1 });
	});

	it("keeps syncing when taking in its own revision fails, and takes it in on the next pull", async () => {
		await upgradeSignedOut();
		account.set(ID, { texts: [OLD, NEW], maps: [runsBetween(OLD, NEW)], wordPosition: 6 });
		account.set("b2", { texts: [MID], maps: [], wordPosition: 0 });
		signedIn.current = true;
		const spy = vi
			.spyOn(queries, "takeInIdentityRevision")
			.mockRejectedValue(new Error("database is locked"));
		await fullSync();
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
		// The rest of the pull still lands.
		expect(await getBook("b2")).toBeDefined();
		for (const entry of entriesOf(ID)) expect(entry.contentRev).not.toBe(1);

		await fullSync();
		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect(highlightRow()).toEqual({ start_word: 6, end_word: 7 });
	});

	it("keeps a sitting in the new text home until the revision settles", async () => {
		await upgradeSignedOut();
		await queries.addReadingSession({
			id: "s-new",
			bookId: ID,
			mode: "scroll",
			startedAt: Date.now() - 60_000,
			endedAt: Date.now(),
			durationMs: 60_000,
			wordsRead: 2,
			startWord: wordPos(6),
			endWord: wordPos(7),
			furthestWord: wordPos(7),
			updatedAt: Date.now(),
		});
		const held = account.get(ID);
		if (held) held.withheld = true;
		signedIn.current = true;
		await fullSync();
		await fullSync();

		const sittings = () => pushes.flatMap((p) => p.readingSessions).filter((s) => s.bookId === ID);
		expect(sittings()).toEqual([]);

		if (held) held.withheld = false;
		await fullSync();
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		expect(sittings().at(-1)).toMatchObject({ sessionId: "s-new", startWord: 6, endWord: 7 });
		expect(entriesOf(ID).at(-1)).toMatchObject({ contentRev: 2 });
	});

	it("keeps the record and the device's anchors home while a refused revision waits for the reader", async () => {
		await upgradeSignedOut();
		signedIn.current = true;
		refuseRevisions = true;
		await fullSync();
		const release = holdBookText(ID);
		pushes.length = 0;
		await fullSync();
		await fullSync();

		// Counted in NEW, none of them may go up as revision 1 of OLD.
		expect(entriesOf(ID)).toEqual([]);
		expect(pushes.flatMap((p) => p.highlights ?? []).filter((h) => h.bookId === ID)).toEqual([]);
		expect(account.get(ID)?.wordPosition).toBe(5);
		expect((await localRevisions()).has(ID)).toBe(true);

		release();
		await fullSync();
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect((await localRevisions()).has(ID)).toBe(false);
	});

	it("holds the book against a server that ignores the first revision's hash", async () => {
		await upgradeSignedOut();
		ignoresFirstRevHashes = true;
		signedIn.current = true;
		await fullSync();
		await fullSync();

		expect(entriesOf(ID)).toEqual([]);
		expect(account.get(ID)).toMatchObject({ texts: [OLD], wordPosition: 5 });
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: 6 });
		expect((await getBookContent(ID))?.content).toBe(NEW);
		expect(highlightRow()).toEqual({ start_word: 6, end_word: 7 });

		ignoresFirstRevHashes = false;
		await fullSync();
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
	});

	it("pushes the revision again when the server asks to check it later", async () => {
		await upgradeSignedOut();
		signedIn.current = true;
		checkLater = 1;
		await fullSync();
		await fullSync();

		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 6 });
		expect((await getBookContent(ID))?.content).toBe(NEW);
	});

	it("records nothing for the account when the revision itself fails", async () => {
		signedIn.current = false;
		const spy = vi
			.spyOn(queries, "takeInBookRevision")
			.mockRejectedValueOnce(new Error("database is locked"));
		const book = await getBook(ID);
		const result = await reviseBook({
			bookId: ID,
			fromRev: 1,
			content: NEW,
			markup: null,
			chapters: null,
			linkRanges: null,
			tokenizerVersion: 1,
			wordCount: WordIndex.build(NEW).wordCount,
			size: utf8ByteLength(NEW),
			contentHash: hashOf(NEW),
			runs: runsBetween(OLD, NEW),
			keepsText: false,
			importerVersion: 2,
		});
		spy.mockRestore();

		expect(result).toEqual({ ok: false, reason: "unknown" });
		expect((await localRevisions()).has(ID)).toBe(false);
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, wordPosition: book?.wordPosition });
	});

	it("aligns to the account's text when the revised book is too large to push", async () => {
		await upgradeSignedOut();
		raw.prepare("UPDATE books SET size = ? WHERE id = ?").run(MAX_SYNCED_CONTENT_BYTES + 1, ID);
		signedIn.current = true;
		await fullSync();
		await fullSync();

		expect(account.get(ID)?.texts).toEqual([OLD]);
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect((await localRevisions()).has(ID)).toBe(false);
		// Aligned first, so the position that goes up counts the account's words.
		expect(account.get(ID)?.wordPosition).toBe((await getBook(ID))?.wordPosition);
	});

	it("aligns to the account's text when another device only restyled it meanwhile", async () => {
		await upgradeSignedOut();
		account.set(ID, {
			texts: [OLD, OLD],
			maps: [runsBetween(OLD, OLD)],
			wordPosition: 5,
		});
		signedIn.current = true;
		await fullSync();

		// Its identity step kept OLD: this device's NEW must not ride under it.
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect(await getBook(ID)).toMatchObject({ contentRev: 2 });
		expect(account.get(ID)?.texts).toEqual([OLD, OLD]);
		expect((await localRevisions()).has(ID)).toBe(false);
	});

	it("holds the record while the account withholds the book from this device", async () => {
		await upgradeSignedOut();
		const held = account.get(ID);
		if (held) held.withheld = true;
		signedIn.current = true;
		await fullSync();

		expect(entriesOf(ID)).toEqual([]);
		expect((await localRevisions()).has(ID)).toBe(true);
		expect((await getBookContent(ID))?.content).toBe(NEW);
	});

	it("uploads the revised text when the account holds the book without a text", async () => {
		await upgradeSignedOut();
		const held = account.get(ID);
		if (held) held.noText = true;
		signedIn.current = true;
		await fullSync();

		expect((await localRevisions()).has(ID)).toBe(false);
		expect(entriesOf(ID).at(-1)).toMatchObject({ contentRev: 1, content: NEW, wordPosition: 6 });
	});

	it("lets go of the record when the account holds an older revision than it came from", async () => {
		signedIn.current = true;
		await revise(OLD, MID);
		signedIn.current = false;
		await revise(MID, NEW);
		account.set(ID, { texts: [OLD], maps: [], wordPosition: 5 });
		signedIn.current = true;
		await fullSync();

		expect((await localRevisions()).has(ID)).toBe(false);
		// The device keeps its text and stays on "six"; the account's first text is not replaced.
		expect(await getBook(ID)).toMatchObject({ contentRev: 2, wordPosition: 4 });
		expect((await getBookContent(ID))?.content).toBe(NEW);
		expect(account.get(ID)?.texts).toEqual([OLD]);
	});

	it("keeps its own position when the account's textless row read further in the old text", async () => {
		await upgradeSignedOut();
		account.set(ID, {
			texts: [OLD],
			maps: [],
			wordPosition: 9,
			updatedAt: Date.now() + 60_000,
			noText: true,
		});
		signedIn.current = true;
		await fullSync();

		expect((await getBook(ID))?.wordPosition).toBe(6);
	});

	it("settles nothing while a signed-out upgrade is between its record and its text", async () => {
		signedIn.current = false;
		// Named by its hash, the book comes with the account's text: evidence enough to settle.
		raw.prepare("UPDATE books SET content_hash = ? WHERE id = ?").run(hashOf(OLD), ID);
		const set = Preferences.set;
		let pulled = false;
		const spy = vi.spyOn(Preferences, "set").mockImplementation(async (entry) => {
			await set(entry);
			if (pulled || entry.key !== "sync_local_revisions") return;
			pulled = true;
			signedIn.current = true;
			await fullSync();
		});
		try {
			await revise(OLD, NEW);
		} finally {
			spy.mockRestore();
		}
		expect(pulled).toBe(true);
		expect((await localRevisions()).has(ID)).toBe(true);

		await fullSync();
		expect(account.get(ID)?.texts).toEqual([OLD, NEW]);
		expect((await getBook(ID))?.contentRev).toBe(2);
	});
});

describe("missing symbols added while signed out, then signed in", () => {
	// Version 1 counts none of "+", "=", "&" or "Москва"; every anchor sits after them.
	const SYMBOLS = "Sum a + b = c & Москва here. One two three four five six seven eight nine ten.";
	const v1 = WordIndex.build(SYMBOLS, 1);
	const v2 = WordIndex.build(SYMBOLS, 2);
	const wordOf = (index: WordIndex, n: number) => index.wordAt(wordPos(n)).word;
	const v1Of = (word: string) => v1.listEntries().findIndex((e) => e.word === word);

	beforeEach(async () => {
		raw.exec("DELETE FROM book_content; DELETE FROM books;");
		await addServerBookWithContent(
			{
				id: ID,
				title: "Counting",
				fileFormat: "txt",
				size: utf8ByteLength(SYMBOLS),
				wordPosition: wordPos(v1Of("five")),
				wordCount: v1.wordCount,
				isActive: false,
				addedAt: 1,
				updatedAt: 1,
				metadataUpdatedAt: 1,
			},
			SYMBOLS,
			null,
			null,
			null,
		);
		account.set(ID, { texts: [SYMBOLS], maps: [], wordPosition: v1Of("five") });
		await addHighlight({
			id: "h-new",
			bookId: ID,
			startWord: wordPos(v1Of("seven")),
			startCharInWord: 0,
			endWord: wordPos(v1Of("eight")),
			endCharInWord: 5,
			color: "yellow",
			note: null,
			text: "seven eight",
			createdAt: 1,
			updatedAt: 1,
		});
		await addBookmark({ bookId: ID, word: wordPos(v1Of("nine")) }, 1);
	});

	it("pushes the version 2 count as the next revision, with every anchor on its word", async () => {
		signedIn.current = false;
		expect(await retokenizeBook(ID)).toMatchObject({ ok: true });
		expect(await getBook(ID)).toMatchObject({ contentRev: 1, tokenizerVersion: 2 });

		signedIn.current = true;
		await fullSync();

		const book = await getBook(ID);
		expect(book).toMatchObject({ contentRev: 2, tokenizerVersion: 2, wordCount: v2.wordCount });
		expect(wordOf(v2, book?.wordPosition ?? -1)).toBe("five");
		const mark = highlightRow() as { start_word: number; end_word: number };
		expect([wordOf(v2, mark.start_word), wordOf(v2, mark.end_word)]).toEqual(["seven", "eight"]);
		expect((await getBookContent(ID))?.content).toBe(SYMBOLS);

		const held = account.get(ID);
		expect(held?.texts).toEqual([SYMBOLS, SYMBOLS]);
		expect(held?.versions).toEqual([1, 2]);
		expect(wordOf(v2, held?.wordPosition ?? -1)).toBe("five");
		const pushed = pushes.at(-1)?.highlights?.find((h) => h.highlightId === "h-new");
		expect(pushed).toMatchObject({ startWord: mark.start_word, endWord: mark.end_word });
		const bookmark = pushes.at(-1)?.bookmarks?.find((b) => b.bookId === ID);
		expect(wordOf(v2, bookmark?.word ?? -1)).toBe("nine");
		for (const entry of entriesOf(ID)) expect(entry.contentRev).toBe(2);
		expect((await localRevisions()).has(ID)).toBe(false);
	});
});
