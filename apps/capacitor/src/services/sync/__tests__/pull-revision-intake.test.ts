// @vitest-environment node
import {
	type EqualRun,
	HAVE_REV_HASH_CHARS,
	revisionContentHash,
	SERVER_SYNC_CAPABILITIES,
	type SyncResponse,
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
	writeTransaction: <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
}));
afterAll(close);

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
vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => true),
}));

let pullResponse: SyncResponse;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch,
}));

const { pullSync } = await import("../index");
const { holdBookText } = await import("../../book-text-holds");
const { onTextIndexSignals } = await import("../../search/text-index-signals");
const { textIndex } = await import("../../search/text-index");
const { addServerBookWithContent, getBook, getBookContent, writeReaderPosition } = await import(
	"../../db/queries/books"
);

const REV1 = "One two three four five six seven eight nine ten.";
const REV2 = "One two three five six seven new words eight nine ten.";
const RUNS: EqualRun[] = [
	{ from: 0, to: 0, length: 3 },
	{ from: 4, to: 3, length: 3 },
	{ from: 7, to: 8, length: 3 },
];
// Shares too few words with REV1 for the device to align the two.
const UNRELATED = "Alpha beta gamma delta epsilon zeta eta theta iota kappa.";
const TAKEN = "aaaaaaaa";
const HELD = "bbbbbbbb";

async function seed(id: string) {
	await addServerBookWithContent(
		{
			id,
			title: id,
			fileFormat: "txt",
			size: REV1.length,
			wordPosition: wordPos(5),
			wordCount: WordIndex.build(REV1).wordCount,
			isActive: false,
			addedAt: 1,
			updatedAt: 1,
			metadataUpdatedAt: 1,
		},
		REV1,
		null,
		null,
		null,
	);
}

function serverBook(bookId: string, withMaps: boolean) {
	return {
		bookId,
		title: bookId,
		author: null,
		fileSize: REV2.length,
		wordCount: WordIndex.build(REV2).wordCount,
		wordPosition: 4,
		content: REV2,
		contentRev: 2,
		...(withMaps ? { revisionMaps: [{ fromRev: 1, runs: RUNS }] } : {}),
		chapterStatus: "fetched" as const,
		deleted: false,
		updatedAt: 1,
	};
}

// Counts words of revision 2: "new words".
function serverHighlight(bookId: string) {
	return {
		highlightId: `h-${bookId}`,
		bookId,
		startWord: 6,
		startCharInWord: 0,
		endWord: 7,
		endCharInWord: 5,
		color: "yellow" as const,
		note: null,
		text: "new words",
		deleted: false,
		createdAt: 5,
		updatedAt: 5,
	};
}

beforeEach(async () => {
	raw.exec("DELETE FROM highlights; DELETE FROM book_content; DELETE FROM books;");
	await seed(TAKEN);
	await seed(HELD);
	authedFetch.mockReset();
	authedFetch.mockImplementation(async () => Response.json(pullResponse));
	pullResponse = {
		books: [serverBook(TAKEN, true), { ...serverBook(HELD, false), content: UNRELATED }],
		settings: null,
		highlights: [serverHighlight(TAKEN), serverHighlight(HELD)],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
	};
});

describe("a pull carrying a later revision", () => {
	it("takes the text in and merges what counts words in it", async () => {
		await pullSync();
		expect(await getBook(TAKEN)).toMatchObject({ contentRev: 2, wordPosition: 4 });
		expect((await getBookContent(TAKEN))?.content).toBe(REV2);
		expect(raw.prepare("SELECT book_id FROM highlights").all()).toEqual([{ book_id: TAKEN }]);
	});

	it("tells the book text index which text it took in, and has it catch up", async () => {
		const touched: string[] = [];
		const stop = onTextIndexSignals({ touch: (ids) => touched.push(...ids), pause: () => {} });
		const reconcile = vi.spyOn(textIndex, "reconcile").mockResolvedValue();
		try {
			await pullSync();
			expect(touched).toContain(TAKEN);
			expect(touched).not.toContain(HELD);
			expect(reconcile).toHaveBeenCalled();
		} finally {
			stop();
			reconcile.mockRestore();
		}
	});

	it("merges nothing of a book it cannot take in, which keeps its text", async () => {
		await pullSync();
		expect(await getBook(HELD)).toMatchObject({ contentRev: 1, wordPosition: 5 });
		expect((await getBookContent(HELD))?.content).toBe(REV1);
	});

	it("aligns its own text to one that comes without maps, and takes it in", async () => {
		pullResponse.books = [serverBook(HELD, false)];
		pullResponse.highlights = [serverHighlight(HELD)];
		await pullSync();
		expect(await getBook(HELD)).toMatchObject({ contentRev: 2, wordPosition: 4 });
		expect((await getBookContent(HELD))?.content).toBe(REV2);
		expect(raw.prepare("SELECT book_id, start_word FROM highlights").all()).toEqual([
			{ book_id: HELD, start_word: 6 },
		]);
	});

	it("takes another text of the revision it holds in the same way", async () => {
		pullResponse.books = [{ ...serverBook(HELD, false), contentRev: 1 }];
		pullResponse.highlights = [serverHighlight(HELD)];
		await pullSync();
		expect(await getBook(HELD)).toMatchObject({ contentRev: 1, wordPosition: 4 });
		expect((await getBookContent(HELD))?.content).toBe(REV2);
		expect(raw.prepare("SELECT book_id, start_word FROM highlights").all()).toEqual([
			{ book_id: HELD, start_word: 6 },
		]);
	});

	it("merges nothing of another text of its revision it cannot align", async () => {
		pullResponse.books = [{ ...serverBook(HELD, false), contentRev: 1, content: UNRELATED }];
		pullResponse.highlights = [serverHighlight(HELD)];
		await pullSync();
		expect(await getBook(HELD)).toMatchObject({ contentRev: 1, wordPosition: 5 });
		expect((await getBookContent(HELD))?.content).toBe(REV1);
		expect(raw.prepare("SELECT book_id FROM highlights").all()).toEqual([]);
	});

	it("puts a highlight the server's remap snapped back on its text", async () => {
		pullResponse.highlights = [
			{ ...serverHighlight(TAKEN), startWord: 4, endWord: 5, anchorSnapped: true },
		];
		await pullSync();
		const row = () =>
			raw.prepare("SELECT start_word, end_word FROM highlights WHERE id = ?").get(`h-${TAKEN}`);
		await vi.waitFor(() => expect(row()).toEqual({ start_word: 6, end_word: 7 }));
	});

	it("states the revision it holds, and its text's hash, on the next pull", async () => {
		await pullSync();
		await pullSync();
		const [, init] = authedFetch.mock.calls.filter(([path]) =>
			String(path).startsWith("/api/sync?"),
		)[1];
		const hash = revisionContentHash(REV2, 1).slice(0, HAVE_REV_HASH_CHARS);
		expect(new Headers(init?.headers).get("X-Sync-Have-Revs")).toBe(`${TAKEN}@2:${hash}`);
	});
});

describe("device B resumed in the reader at an older revision", () => {
	// Device A read on to "eight" in revision 2 after B last saved.
	const fromA = { ...serverBook(HELD, true), wordPosition: 8, updatedAt: 500 };

	it("gets A's newer position and never overwrites it with its own older one", async () => {
		pullResponse = { ...pullResponse, books: [fromA], highlights: [] };
		const seeded = await getBook(HELD);
		if (!seeded) throw new Error("not seeded");
		const release = holdBookText(HELD);

		await pullSync();
		// "eight" in the text B's reader holds.
		expect(await getBook(HELD)).toMatchObject({ contentRev: 1, wordPosition: 7, updatedAt: 500 });
		expect((await getBookContent(HELD))?.content).toBe(REV1);

		const older = await writeReaderPosition(HELD, {
			wordPosition: wordPos(5),
			lastRead: Date.now(),
			baseRev: seeded.updatedAt,
			contentRev: seeded.contentRev,
		});
		expect(older.isWritten).toBe(false);

		release();
		await vi.waitFor(
			async () => expect(await getBook(HELD)).toMatchObject({ contentRev: 2, wordPosition: 8 }),
			{ timeout: 5000 },
		);
		expect((await getBookContent(HELD))?.content).toBe(REV2);
	});
});
