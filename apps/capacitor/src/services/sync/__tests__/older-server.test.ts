// @vitest-environment node
import {
	alignTexts,
	revisionContentHash,
	SERVER_SYNC_CAPABILITIES,
	type SyncResponse,
	utf8ByteLength,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
import { QueryObserver } from "@tanstack/react-query";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

// LESE-134.12 ac-1: a 3.0 app signed in to a server still on 2.2. That server
// keeps no revisions: it strips contentRev and the revision fields from a push
// and stores the pushed text over the account's (v2.2.0 apps/web/src/routes/api/sync.ts,
// COALESCE(excluded.content, sync_books.content)), so every 2.2 device would read
// positions counted in another text. The app pauses sync and keeps all it holds.

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
	writeTransaction: <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
}));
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
	posts: [] as string[],
	pulls: 0,
	answer: (): unknown => ({}),
}));
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: vi.fn(async (_path: string, options?: { method?: string; body?: string }) => {
		if (options?.body) {
			server.posts.push(options.body);
			return Response.json({ books: [], settingsUpdatedAt: null });
		}
		server.pulls++;
		return Response.json(server.answer());
	}),
}));

const { fullSync, pushSync, fetchAccountTombstones, getServerOlder, dismissServerOlderNotice } =
	await import("../index");
const { ServerOlderError } = await import("../server-older");
const { reviseBook } = await import("../../book-upgrade/revise");
const { addServerBookWithContent, getBook, getBookContent, writeReaderPosition } = await import(
	"../../db/queries/books"
);
const { addHighlight } = await import("../../db/queries/highlights");
const { forgetLocalRevision, localRevisions, _resetLocalRevisionsForTests } = await import(
	"../local-revisions"
);
const { clearAccountScopedState } = await import("../session");
const { _resetUnmeasuredPushWaitsForTests, _setPullRetryDelaysForTests } = await import("../index");
const { recordServerTime } = await import("../server-clock");

recordServerTime({ serverTime: Date.now(), sentAt: Date.now(), receivedAt: Date.now() });
_setPullRetryDelaysForTests([0, 0]);

const ID = "0ad5e2a2";
const OLD = "One two three four five six seven eight nine ten.";
const NEW = "One two three five six seven new words eight nine ten.";

/** The fields a 2.2 server's SyncBookSchema keeps; z.object strips the rest. */
const BOOK_FIELDS_2_2 = [
	"bookId",
	"title",
	"author",
	"fileSize",
	"wordCount",
	"wordPosition",
	"content",
	"coverImage",
	"chapters",
	"linkRanges",
	"source",
	"catalogId",
	"sourceUrl",
	"finishedAt",
	"addedAt",
	"firstSittingAt",
	"description",
	"language",
	"status",
	"rating",
	"review",
	"tags",
	"hideFromProfile",
	"metadataUpdatedAt",
	"seriesName",
	"seriesIndex",
	"seriesUpdatedAt",
	"seriesId",
	"chapterIndex",
	"chapterSourceUrl",
	"chapterStatus",
	"deleted",
	"updatedAt",
] as const;

/** The account as a 2.2 server holds it: one text per book, the last one pushed, stamped after anything here. */
const account = {
	content: OLD,
	wordPosition: wordPos(2),
	updatedAt: Date.now() + 60_000,
	highlightText: "two three",
};

/** v2.2.0's GET /api/sync answer: no serverCapabilities, no revision fields. */
function pull22(): SyncResponse {
	const book: Record<string, unknown> = {
		bookId: ID,
		title: "Counting",
		author: null,
		fileSize: account.content.length,
		wordCount: WordIndex.build(account.content).wordCount,
		wordPosition: account.wordPosition,
		// A 3.0 server would withhold this text from a device that holds another one.
		content: account.content,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: account.updatedAt,
		contentRev: 9,
	};
	const books = [
		Object.fromEntries(
			Object.entries(book).filter(([k]) => (BOOK_FIELDS_2_2 as readonly string[]).includes(k)),
		),
	];
	return {
		books,
		settings: null,
		highlights: [
			{
				highlightId: "h-server",
				bookId: ID,
				startWord: wordPos(1),
				startCharInWord: 0,
				endWord: wordPos(2),
				endCharInWord: 5,
				color: "blue",
				note: null,
				text: account.highlightText,
				createdAt: account.updatedAt,
				updatedAt: account.updatedAt,
				deleted: false,
			},
		],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		deletedSessionIds: [],
		deletedSessionIdsAsOf: 1,
		contentBookIds: [ID],
		serverTime: Date.now(),
	} as unknown as SyncResponse;
}

function pull30(): SyncResponse {
	return {
		books: [],
		settings: null,
		highlights: [],
		glossaryEntries: [],
		series: [],
		readingSessions: [],
		contentBookIds: [],
		serverTime: Date.now(),
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
	};
}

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

function runs(from: string, to: string) {
	const aligned = alignTexts({ text: from }, { text: to });
	if (!aligned.ok) throw new Error(aligned.message);
	return aligned.runs;
}

async function revise(from: string, to: string) {
	const book = await getBook(ID);
	if (!book) throw new Error("not seeded");
	return reviseBook({
		bookId: ID,
		fromRev: book.contentRev,
		content: to,
		markup: null,
		chapters: null,
		linkRanges: null,
		tokenizerVersion: 1,
		wordCount: WordIndex.build(to).wordCount,
		size: utf8ByteLength(to),
		contentHash: revisionContentHash(to, 1),
		runs: runs(from, to),
		keepsText: false,
		importerVersion: 2,
	});
}

/** Signed out: the book moves to NEW, the reader goes on to "new", a passage of NEW is marked. */
async function readAndReviseSignedOut() {
	signedIn.current = false;
	expect(await revise(OLD, NEW)).toEqual({ ok: true });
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

const snapshot = async () => ({
	book: raw
		.prepare("SELECT word_position, content_rev, updated_at, deleted FROM books WHERE id = ?")
		.get(ID),
	content: (await getBookContent(ID))?.content,
	highlights: raw
		.prepare("SELECT id, start_word, end_word, color, text FROM highlights ORDER BY id")
		.all(),
	localRevision: (await localRevisions()).get(ID) ?? null,
});

beforeEach(async () => {
	raw.exec("DELETE FROM highlights; DELETE FROM book_content; DELETE FROM books;");
	await forgetLocalRevision(ID);
	_resetLocalRevisionsForTests();
	_resetUnmeasuredPushWaitsForTests();
	await clearAccountScopedState();
	server.posts.length = 0;
	server.pulls = 0;
	server.answer = pull22;
	await seed();
});

describe("a 3.0 app against a server still on 2.2", () => {
	it("pauses sync: sends nothing and takes in none of the answer", async () => {
		await readAndReviseSignedOut();
		const before = await snapshot();
		signedIn.current = true;

		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		await pushSync();

		expect(server.posts).toEqual([]);
		expect(await snapshot()).toEqual(before);
		expect(before.content).toBe(NEW);
		expect(before.book).toMatchObject({ word_position: wordPos(6), content_rev: 1 });
		expect(before.localRevision).not.toBeNull();
		expect(await getServerOlder()).toEqual({ isOlder: true, isDismissed: false });
	});

	it("takes in nothing from a newer answer on a book it never revised, and asks once", async () => {
		const before = await snapshot();
		signedIn.current = true;

		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);

		expect(server.pulls).toBe(1);
		expect(server.posts).toEqual([]);
		expect(await snapshot()).toEqual(before);
		expect(before.book).toMatchObject({ word_position: wordPos(5), content_rev: 1 });
		expect(before.highlights).toEqual([]);
	});

	it("neither revises a book through it nor changes the text here", async () => {
		signedIn.current = true;
		const outcome = await revise(OLD, NEW);

		expect(outcome.ok).toBe(false);
		expect(server.posts).toEqual([]);
		expect((await getBookContent(ID))?.content).toBe(OLD);
		expect((await getBook(ID))?.contentRev).toBe(1);
	});

	it("gives a restore no account to merge against", async () => {
		signedIn.current = true;
		expect(await fetchAccountTombstones([{ id: ID, contentRev: 1 }])).toBeNull();
	});

	it("stops pushing when the server is rolled back while the app runs", async () => {
		signedIn.current = true;
		server.answer = pull30;
		await fullSync();
		const pushedOnCapable = server.posts.length;
		expect(pushedOnCapable).toBeGreaterThan(0);

		server.answer = pull22;
		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		await writeReaderPosition(ID, {
			wordPosition: wordPos(7),
			lastRead: Date.now(),
			baseRev: (await getBook(ID))?.updatedAt ?? 0,
			contentRev: 1,
		});
		await pushSync();

		expect(server.posts).toHaveLength(pushedOnCapable);
		expect((await getBook(ID))?.wordPosition).toBe(wordPos(7));
	});

	it("keeps a dismissed notice dismissed, and syncs again once the server is updated", async () => {
		signedIn.current = true;
		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		await dismissServerOlderNotice();
		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		expect(await getServerOlder()).toEqual({ isOlder: true, isDismissed: true });

		server.answer = pull30;
		await fullSync();

		expect(await getServerOlder()).toEqual({ isOlder: false, isDismissed: false });
		expect(server.posts.length).toBeGreaterThan(0);
	});

	it("forgets the older server with the account on sign-out", async () => {
		signedIn.current = true;
		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		await clearAccountScopedState();
		expect(await getServerOlder()).toEqual({ isOlder: false, isDismissed: false });
	});

	it("never puts the library's notices back to loading when a request finds nobody signed in", async () => {
		const { queryClient } = await import("../../query-client");
		const { syncKeys } = await import("../../db/hooks/query-keys");
		const { getWithheldBooks } = await import("../withheld-books");
		signedIn.current = true;
		await expect(fullSync()).rejects.toBeInstanceOf(ServerOlderError);
		const notices = [
			new QueryObserver(queryClient, { queryKey: syncKeys.serverOlder, queryFn: getServerOlder }),
			new QueryObserver(queryClient, {
				queryKey: syncKeys.withheldBooks,
				queryFn: getWithheldBooks,
			}),
		];
		const stop = notices.map((notice) => notice.subscribe(() => {}));
		await vi.waitFor(() =>
			expect(notices[0].getCurrentResult().data).toMatchObject({ isOlder: true }),
		);
		await vi.waitFor(() => expect(notices[1].getCurrentResult().isPending).toBe(false));
		queryClient.setQueryData(syncKeys.cloudStorage, "the account's");

		await clearAccountScopedState();
		expect(queryClient.getQueryData(syncKeys.serverOlder)).toEqual({
			isOlder: false,
			isDismissed: false,
		});
		expect(queryClient.getQueryData(syncKeys.withheldBooks)).toMatchObject({ count: 0, ids: [] });
		expect(queryClient.getQueryData(syncKeys.cloudStorage)).toBeUndefined();
		expect(notices.map((notice) => notice.getCurrentResult().isPending)).toEqual([false, false]);
		for (const end of stop) end();
	});
});
