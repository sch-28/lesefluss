// @vitest-environment node
//
// LESE-134.12 ac-2: a 2.2 client and a 3.0 client on one account against the 3.0
// server. `pnpm --dir apps/web test:drill:2.2` runs this with the capability gate
// and revision tests it builds on. Skipped when DATABASE_URL is unset.
import { randomUUID } from "node:crypto";
import {
	SERVER_SYNC_CAPABILITIES,
	type SyncBook,
	type SyncBookmark,
	type SyncHighlight,
	type SyncPayload,
	type SyncReadingSession,
	type SyncResponse,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	syncBookmarks,
	syncBookRevisions,
	syncBooks,
	syncHighlights,
	syncReadingSessions,
} from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

/** What a 3.0 build sends; a 2.2 build sends no capabilities header at all. */
const APP_3_0 = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" };
const ID = "dd220001";
const OTHER = "dd220002";

describe.skipIf(!hasDb)("drill: a 2.2 client beside a 3.0 client (integration)", () => {
	const userId = `test-drill22-${randomUUID().slice(0, 8)}`;

	async function wipe() {
		await db.delete(syncHighlights).where(eq(syncHighlights.userId, userId));
		await db.delete(syncBookmarks).where(eq(syncBookmarks.userId, userId));
		await db.delete(syncReadingSessions).where(eq(syncReadingSessions.userId, userId));
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, [userId]));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db.insert(user).values({ id: userId, name: "Drill", email: `${userId}@example.test` });
	});
	beforeEach(wipe);
	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(eq(user.id, userId));
	});

	async function push(extra: Partial<SyncPayload>, headers: Record<string, string> = {}) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...extra,
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
	}

	async function pull(headers: Record<string, string> = {}): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: userId } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	/** A book row as a 2.2 build pushes it: none of the 3.0 fields. */
	const book22 = (bookId: string, overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId,
		title: `Book ${bookId}`,
		author: null,
		fileSize: 11,
		wordCount: 2,
		wordPosition: 0,
		content: "Hello world",
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1_000,
		...overrides,
	});
	const highlight = (bookId: string, overrides: Partial<SyncHighlight> = {}): SyncHighlight => ({
		highlightId: `h-${bookId}`,
		bookId,
		startWord: 1,
		startCharInWord: 0,
		endWord: 1,
		endCharInWord: 5,
		color: "yellow",
		note: null,
		text: "world",
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	});
	const mark = (bookId: string, overrides: Partial<SyncBookmark> = {}): SyncBookmark => ({
		bookmarkId: `m-${bookId}`,
		bookId,
		word: 1,
		label: null,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	});
	const sitting = (
		bookId: string,
		overrides: Partial<SyncReadingSession> = {},
	): SyncReadingSession => ({
		sessionId: `s-${bookId}`,
		bookId,
		mode: "scroll",
		startedAt: 1_000,
		endedAt: 2_000,
		durationMs: 1_000,
		wordsRead: 1,
		startWord: 0,
		endWord: 1,
		furthestWord: null,
		wpmAvg: 200,
		updatedAt: 1_000,
		...overrides,
	});

	/** The 3.0 client revises ID from "Hello world" to "Hello there world": "world" moves to word 2. */
	async function reviseText() {
		await push(
			{
				books: [
					book22(ID, {
						content: "Hello there world",
						fileSize: 17,
						wordCount: 3,
						contentRev: 2,
						updatedAt: 2_000,
						revisionMap: {
							fromRev: 1,
							runs: [
								{ from: 0, to: 0, length: 1 },
								{ from: 1, to: 2, length: 1 },
							],
						},
					}),
				],
				highlights: [highlight(ID, { startWord: 2, endWord: 2, updatedAt: 2_000 })],
				bookmarks: [mark(ID, { word: 2, updatedAt: 2_000 })],
				readingSessions: [sitting(ID, { endWord: 2, updatedAt: 2_000 })],
			},
			APP_3_0,
		);
	}

	test("every client is told the server keeps revisions, a 2.2 one included", async () => {
		expect((await pull()).serverCapabilities).toEqual([...SERVER_SYNC_CAPABILITIES]);
		expect((await pull(APP_3_0)).serverCapabilities).toEqual([...SERVER_SYNC_CAPABILITIES]);
	});

	test("a library a 2.2 client uploads reaches the 3.0 client whole, at the first revision", async () => {
		await push({
			books: [book22(ID, { wordPosition: 1 })],
			highlights: [highlight(ID)],
			bookmarks: [mark(ID)],
			readingSessions: [sitting(ID)],
		});

		const current = await pull(APP_3_0);
		expect(current.books).toEqual([
			expect.objectContaining({
				bookId: ID,
				content: "Hello world",
				wordPosition: 1,
				contentRev: 1,
				textRev: 1,
				tokenizerVersion: 1,
			}),
		]);
		expect(current.highlights).toEqual([expect.objectContaining({ startWord: 1 })]);
		expect(current.bookmarks).toEqual([expect.objectContaining({ word: 1 })]);
		expect(current.readingSessions).toEqual([expect.objectContaining({ endWord: 1 })]);
	});

	test("the 3.0 client's reading reaches the 2.2 client on a book never revised", async () => {
		await push({ books: [book22(ID)], highlights: [highlight(ID)], bookmarks: [mark(ID)] });
		await push(
			{
				books: [
					book22(ID, { content: undefined, contentRev: 1, wordPosition: 1, updatedAt: 2_000 }),
				],
				highlights: [
					highlight(ID, { color: "pink", updatedAt: 2_000 }),
					highlight(ID, {
						highlightId: "h-from-3.0",
						startWord: 0,
						endWord: 0,
						endCharInWord: 5,
						updatedAt: 2_000,
					}),
				],
				bookmarks: [mark(ID, { label: "here", updatedAt: 2_000 })],
			},
			APP_3_0,
		);

		const legacy = await pull();
		expect(legacy.books).toEqual([
			expect.objectContaining({ bookId: ID, wordPosition: 1, content: "Hello world" }),
		]);
		const highlights = [...legacy.highlights].sort((a, b) =>
			a.highlightId.localeCompare(b.highlightId),
		);
		expect(highlights).toEqual([
			expect.objectContaining({
				highlightId: "h-dd220001",
				startWord: 1,
				startCharInWord: 0,
				endWord: 1,
				endCharInWord: 5,
				color: "pink",
			}),
			expect.objectContaining({
				highlightId: "h-from-3.0",
				startWord: 0,
				startCharInWord: 0,
				endWord: 0,
				endCharInWord: 5,
			}),
		]);
		expect(legacy.bookmarks).toEqual([expect.objectContaining({ word: 1, label: "here" })]);
	});

	test("reading sessions travel both ways on a book whose revision keeps the text", async () => {
		await push({ books: [book22(ID)], readingSessions: [sitting(ID)] });
		await push(
			{
				books: [
					book22(ID, {
						contentRev: 2,
						updatedAt: 2_000,
						revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] },
					}),
				],
				readingSessions: [sitting(ID), sitting(ID, { sessionId: "s-from-3.0", updatedAt: 2_000 })],
			},
			APP_3_0,
		);
		const legacy = await pull();
		expect(legacy.readingSessions.map((s) => s.sessionId).sort()).toEqual([
			"s-dd220001",
			"s-from-3.0",
		]);

		await push({
			books: [book22(ID, { content: undefined })],
			readingSessions: [sitting(ID, { sessionId: "s-from-2.2", updatedAt: 3_000 })],
		});
		const current = await pull(APP_3_0);
		expect(current.readingSessions.map((s) => s.sessionId).sort()).toEqual([
			"s-dd220001",
			"s-from-2.2",
			"s-from-3.0",
		]);
	});

	test("after a text change, the 2.2 client's reading lands on the same words in the new text", async () => {
		await push({
			books: [book22(ID), book22(OTHER)],
			highlights: [highlight(ID)],
			bookmarks: [mark(ID)],
			readingSessions: [sitting(ID)],
		});
		await reviseText();

		const legacy = await pull();
		expect(legacy.books.map((b) => b.bookId)).toEqual([OTHER]);
		expect(legacy.withheldBookCount).toBe(1);

		// Still on revision 1, the 2.2 client reads on to "world" and recolours the mark.
		await push({
			books: [book22(ID, { content: undefined, wordPosition: 1, updatedAt: 5_000 }), book22(OTHER)],
			highlights: [highlight(ID, { color: "pink", updatedAt: 5_000 })],
			bookmarks: [mark(ID, { label: "here", updatedAt: 5_000 })],
		});

		const current = await pull(APP_3_0);
		const revised = current.books.find((b) => b.bookId === ID);
		expect(revised).toMatchObject({
			content: "Hello there world",
			contentRev: 2,
			wordPosition: 2,
		});
		expect(current.highlights).toEqual([
			expect.objectContaining({ startWord: 2, endWord: 2, color: "pink" }),
		]);
		expect(current.bookmarks).toEqual([expect.objectContaining({ word: 2, label: "here" })]);
	});

	test("a 2.2 client never deletes what it is not sent, nor writes its old text over the new one", async () => {
		await push({
			books: [book22(ID), book22(OTHER)],
			highlights: [highlight(ID), highlight(OTHER)],
			bookmarks: [mark(ID)],
			readingSessions: [sitting(ID)],
		});
		await reviseText();

		// A 2.2 pull lists neither the book nor its rows, so its next push carries none of them.
		await push({
			books: [book22(OTHER, { content: undefined })],
			highlights: [highlight(OTHER)],
			bookmarks: [],
		});
		// One that still uploads the book carries the text it holds, the first one.
		await push({ books: [book22(ID, { updatedAt: 1_500 })], highlights: [highlight(OTHER)] });

		const [row] = await db
			.select({
				content: syncBooks.content,
				contentRev: syncBooks.contentRev,
				deleted: syncBooks.deleted,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, ID)));
		expect(row).toEqual({ content: "Hello there world", contentRev: 2, deleted: false });
		const current = await pull(APP_3_0);
		expect(current.highlights.filter((h) => h.bookId === ID)).toEqual([
			expect.objectContaining({ deleted: false }),
		]);
		expect(current.bookmarks).toEqual([expect.objectContaining({ bookId: ID, deleted: false })]);
		expect(current.readingSessions).toEqual([expect.objectContaining({ bookId: ID })]);
		expect(current.books.find((b) => b.bookId === ID)).toMatchObject({ wordPosition: 0 });
	});
});
