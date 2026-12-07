// @vitest-environment node
//
// The sync capability gate against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import { ARTICLE_HTML } from "@lesefluss/book-import/test-fixtures/article";
import type {
	SyncBook,
	SyncBookmark,
	SyncGlossaryEntry,
	SyncHighlight,
	SyncPayload,
	SyncReadingGoal,
	SyncReadingSession,
	SyncResponse,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	syncBookCopy,
	syncBookmarks,
	syncBookRevisions,
	syncBooks,
	syncCollectionBooks,
	syncCollections,
	syncGlossaryEntries,
	syncHighlights,
	syncReadingGoals,
	syncReadingSessions,
} from "~/db/schema";
import { handleArticleImportRequest } from "~/lib/article-import";
import { copyBookForUser } from "~/lib/social/copy-book";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const V2 = { "X-Sync-Capabilities": "tokenizer:v2" };
const V1_BOOK = "aaaa0001";
const V2_BOOK = "bbbb0002";

describe.skipIf(!hasDb)("sync capability gate (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const userId = `test-caps-a-${run}`;
	const friend = `test-caps-b-${run}`;
	const all = [userId, friend];

	async function wipe() {
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncGlossaryEntries).where(inArray(syncGlossaryEntries.userId, all));
		await db.delete(syncBookmarks).where(inArray(syncBookmarks.userId, all));
		await db.delete(syncReadingSessions).where(inArray(syncReadingSessions.userId, all));
		await db.delete(syncReadingGoals).where(inArray(syncReadingGoals.userId, all));
		await db.delete(syncCollectionBooks).where(inArray(syncCollectionBooks.userId, all));
		await db.delete(syncCollections).where(inArray(syncCollections.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
	});

	beforeEach(wipe);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await wipe();
		await db.delete(user).where(inArray(user.id, all));
	});

	async function push(
		extra: Partial<SyncPayload>,
		headers: Record<string, string> = {},
		as = userId,
	) {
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
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return res;
	}

	async function pull(headers: Record<string, string> = {}, as = userId): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	function book(bookId: string, overrides: Partial<SyncBook> = {}): SyncBook {
		return {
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
		};
	}

	function highlight(bookId: string): SyncHighlight {
		return {
			highlightId: `h-${bookId}`,
			bookId,
			startWord: 0,
			startCharInWord: 0,
			endWord: 1,
			endCharInWord: 5,
			color: "yellow",
			note: null,
			text: "Hello world",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	function glossary(bookId: string | null): SyncGlossaryEntry {
		return {
			entryId: `g-${bookId ?? "global"}`,
			bookId,
			label: "Hello",
			notes: null,
			color: "blue",
			hideMarker: false,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	function mark(bookId: string): SyncBookmark {
		return {
			bookmarkId: `m-${bookId}`,
			bookId,
			word: 1,
			label: null,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	function sitting(bookId: string): SyncReadingSession {
		return {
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
		};
	}

	function goal(bookId: string): SyncReadingGoal {
		return {
			goalId: `goal-${bookId}`,
			bookId,
			mode: "pace",
			status: "active",
			startedAt: 1_000,
			startWord: 0,
			planStartDate: "2026-11-01",
			planStartWord: 0,
			targetDate: "2026-12-01",
			dailyPercent: 1,
			carriedDaysMet: 0,
			completedAt: null,
			reminderTime: null,
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	/** A library with one v1 and one v2 book, each with every kind of row that belongs to a book. */
	async function seedMixedLibrary() {
		await push(
			{
				books: [book(V1_BOOK), book(V2_BOOK, { tokenizerVersion: 2 })],
				highlights: [highlight(V1_BOOK), highlight(V2_BOOK)],
				glossaryEntries: [glossary(V1_BOOK), glossary(V2_BOOK), glossary(null)],
				bookmarks: [mark(V1_BOOK), mark(V2_BOOK)],
				readingSessions: [sitting(V1_BOOK), sitting(V2_BOOK)],
				readingGoals: [goal(V1_BOOK), goal(V2_BOOK)],
				collections: [
					{
						collectionId: "shelf",
						name: "Shelf",
						sortOrder: 0,
						deleted: false,
						createdAt: 1_000,
						updatedAt: 1_000,
					},
				],
				collectionBooks: [V1_BOOK, V2_BOOK].map((bookId) => ({
					collectionId: "shelf",
					bookId,
					deleted: false,
					updatedAt: 1_000,
				})),
			},
			V2,
		);
	}

	async function liveRows(table: typeof syncHighlights | typeof syncGlossaryEntries) {
		const rows = await db
			.select({ bookId: table.bookId })
			.from(table)
			.where(and(eq(table.userId, userId), eq(table.deleted, false)));
		return rows.map((r) => r.bookId).sort();
	}

	test("a client without tokenizer:v2 does not receive a v2 book or anything tied to it", async () => {
		await seedMixedLibrary();
		const data = await pull();
		expect(data.books.map((b) => b.bookId)).toEqual([V1_BOOK]);
		expect(data.highlights.map((h) => h.bookId)).toEqual([V1_BOOK]);
		expect(data.glossaryEntries?.map((g) => g.bookId).sort()).toEqual([V1_BOOK, null].sort());
		expect(data.bookmarks?.map((m) => m.bookId)).toEqual([V1_BOOK]);
		expect(data.readingSessions?.map((r) => r.bookId)).toEqual([V1_BOOK]);
		expect(data.readingGoals?.map((g) => g.bookId)).toEqual([V1_BOOK]);
		expect(data.collectionBooks?.map((c) => c.bookId)).toEqual([V1_BOOK]);
	});

	test("the withheld book still counts as stored, so a released client does not re-upload it", async () => {
		await seedMixedLibrary();
		const data = await pull();
		expect(data.contentBookIds?.sort()).toEqual([V1_BOOK, V2_BOOK]);
		expect(data.withheldBookCount).toBe(1);
		expect(data.withheldBookIds).toEqual([V2_BOOK]);
		expect((await pull(V2)).withheldBookCount).toBe(0);
		expect((await pull(V2)).withheldBookIds).toEqual([]);
	});

	test("the deletion of a withheld book reaches the client as a content-free tombstone", async () => {
		await seedMixedLibrary();
		await push(
			{ books: [book(V2_BOOK, { deleted: true, content: undefined, updatedAt: 3_000 })] },
			V2,
		);
		const data = await pull();
		const tombstone = data.books.find((b) => b.bookId === V2_BOOK);
		expect(tombstone).toMatchObject({ deleted: true });
		expect(tombstone?.content).toBeUndefined();
		expect(tombstone?.tokenizerVersion).toBeUndefined();
		expect(data.withheldBookCount).toBe(0);
		expect(data.highlights.map((h) => h.bookId)).toEqual([V1_BOOK]);
	});

	test("a serial chapter row stays on tokenizer v1 whatever a client pushes", async () => {
		await push(
			{
				books: [
					book("cccc0003", {
						content: undefined,
						seriesId: "dddd0004",
						chapterIndex: 0,
						tokenizerVersion: 2,
					}),
				],
			},
			V2,
		);
		const data = await pull();
		expect(data.books).toEqual([
			expect.objectContaining({ bookId: "cccc0003", tokenizerVersion: 1 }),
		]);
		expect(data.withheldBookCount).toBe(0);
	});

	test("a client that declares tokenizer:v2 receives the v2 book with its version", async () => {
		await seedMixedLibrary();
		const data = await pull(V2);
		const byId = new Map(data.books.map((b) => [b.bookId, b]));
		expect(byId.get(V1_BOOK)?.tokenizerVersion).toBe(1);
		expect(byId.get(V2_BOOK)?.tokenizerVersion).toBe(2);
		expect(byId.get(V2_BOOK)?.content).toBe("Hello world");
		expect(data.highlights.map((h) => h.bookId).sort()).toEqual([V1_BOOK, V2_BOOK]);
		expect(data.bookmarks?.map((m) => m.bookId).sort()).toEqual([V1_BOOK, V2_BOOK]);
	});

	test("a push from a client that cannot see the v2 book leaves its highlights and glossary alive", async () => {
		await seedMixedLibrary();
		// What a 2.1 client sends back: only what it pulled.
		await push({
			books: [book(V1_BOOK, { content: undefined, updatedAt: 2_000 })],
			highlights: [highlight(V1_BOOK)],
			glossaryEntries: [glossary(V1_BOOK), glossary(null)],
		});
		expect(await liveRows(syncHighlights)).toEqual([V1_BOOK, V2_BOOK]);
		expect(await liveRows(syncGlossaryEntries)).toEqual([V1_BOOK, V2_BOOK, null].sort());
	});

	test("with ARTICLE_BOOK_FORMAT on, an article the extension saves is a v2 book a client without tokenizer:v2 never receives, its own books untouched", async () => {
		await push({ books: [book(V1_BOOK, { wordPosition: 1 })], highlights: [highlight(V1_BOOK)] });
		const saved = await handleArticleImportRequest(
			new Request("https://lesefluss.test/api/import/article", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ html: ARTICLE_HTML, url: "https://example.com/river" }),
			}),
			userId,
			{ articleBookFormat: true },
		);
		const { id: article } = (await saved.json()) as { id: string };

		const legacy = await pull();
		expect(legacy.books.map((b) => b.bookId)).toEqual([V1_BOOK]);
		expect(legacy.books[0]).toMatchObject({ wordPosition: 1, tokenizerVersion: 1 });
		expect(legacy.highlights.map((h) => h.bookId)).toEqual([V1_BOOK]);
		expect(legacy.withheldBookIds).toEqual([article]);

		await push({
			books: [book(V1_BOOK, { content: undefined, wordPosition: 2, updatedAt: 2_000 })],
		});
		const capable = await pull(V2);
		const byId = new Map(capable.books.map((b) => [b.bookId, b]));
		expect(byId.get(article)).toMatchObject({ tokenizerVersion: 2, deleted: false });
		expect(byId.get(V1_BOOK)).toMatchObject({ wordPosition: 2, tokenizerVersion: 1 });
	});

	test("a stale copy on such a client never reverts a newer highlight or glossary edit", async () => {
		await seedMixedLibrary();
		const edited = { color: "pink", updatedAt: 5_000 } as const;
		await push(
			{
				books: [],
				highlights: [
					{ ...highlight(V1_BOOK), ...edited },
					{ ...highlight(V2_BOOK), ...edited },
				],
				glossaryEntries: [
					{ ...glossary(V1_BOOK), ...edited },
					{ ...glossary(V2_BOOK), ...edited },
					glossary(null),
				],
			},
			V2,
		);
		// The 2.1 device still holds its 1_000 copies; it only re-pulls the v1 book's rows.
		await push({
			highlights: [highlight(V1_BOOK), highlight(V2_BOOK)],
			glossaryEntries: [glossary(V1_BOOK), glossary(V2_BOOK), glossary(null)],
		});
		const colors = async (table: typeof syncHighlights | typeof syncGlossaryEntries) =>
			Object.fromEntries(
				(
					await db
						.select({ bookId: table.bookId, color: table.color })
						.from(table)
						.where(eq(table.userId, userId))
				).map((r) => [r.bookId ?? "global", r.color]),
			);
		expect(await colors(syncHighlights)).toEqual({ [V1_BOOK]: "yellow", [V2_BOOK]: "pink" });
		expect(await colors(syncGlossaryEntries)).toMatchObject({
			[V1_BOOK]: "blue",
			[V2_BOOK]: "pink",
		});
	});

	test("an empty list from such a client deletes nothing: it sends one with that sync off", async () => {
		await seedMixedLibrary();
		await push({
			books: [book(V1_BOOK, { content: undefined })],
			highlights: [],
			glossaryEntries: [],
		});
		expect(await liveRows(syncHighlights)).toEqual([V1_BOOK, V2_BOOK]);
		expect(await liveRows(syncGlossaryEntries)).toEqual([V1_BOOK, V2_BOOK, null].sort());
	});

	test("a list from such a client tombstones what it omits on the books it lists", async () => {
		await seedMixedLibrary();
		await push({
			books: [book(V1_BOOK, { content: undefined })],
			glossaryEntries: [glossary(null)],
		});
		expect(await liveRows(syncGlossaryEntries)).toEqual([V2_BOOK, null].sort());
	});

	test("a list from such a client that names the v2 book leaves that book's rows alone", async () => {
		await seedMixedLibrary();
		await push({
			books: [
				book(V1_BOOK, { content: undefined }),
				book(V2_BOOK, { content: undefined, updatedAt: 500 }),
			],
			highlights: [highlight(V1_BOOK)],
			glossaryEntries: [glossary(V1_BOOK), glossary(null)],
		});
		expect(await liveRows(syncHighlights)).toEqual([V1_BOOK, V2_BOOK]);
		expect(await liveRows(syncGlossaryEntries)).toEqual([V1_BOOK, V2_BOOK, null].sort());
	});

	test("a push from a client that sees the v2 book tombstones what it omits there too", async () => {
		await seedMixedLibrary();
		await push(
			{
				books: [
					book(V1_BOOK, { content: undefined }),
					book(V2_BOOK, { content: undefined, tokenizerVersion: 2 }),
				],
				highlights: [],
				glossaryEntries: [],
			},
			{ "X-Sync-Capabilities": "tokenizer:v2,book-revisions" },
		);
		expect(await liveRows(syncHighlights)).toEqual([]);
		expect(await liveRows(syncGlossaryEntries)).toEqual([]);
	});

	test("a 2.1 client with only v1 books syncs exactly as before", async () => {
		await push({
			books: [book(V1_BOOK)],
			highlights: [highlight(V1_BOOK)],
			glossaryEntries: [glossary(null)],
			bookmarks: [mark(V1_BOOK)],
		});
		const legacy = await pull();
		const declared = await pull(V2);
		expect(legacy.books).toEqual(declared.books);
		expect(legacy.highlights).toEqual(declared.highlights);
		expect(legacy.glossaryEntries).toEqual(declared.glossaryEntries);
		expect(legacy.bookmarks).toEqual(declared.bookmarks);
		expect(legacy.books[0]).toMatchObject({ bookId: V1_BOOK, tokenizerVersion: 1 });
		// Its last highlight removed reads as highlight sync off, which deletes nothing (LESE-248).
		await push({ books: [book(V1_BOOK, { content: undefined })], highlights: [] });
		expect(await liveRows(syncHighlights)).toEqual([V1_BOOK]);
	});

	test("the version moves with neither a metadata push nor a re-upload of the same revision", async () => {
		await push({ books: [book(V2_BOOK, { tokenizerVersion: 2 })] }, V2);
		// A metadata-only push (no content) claiming another version is ignored.
		await push(
			{ books: [book(V2_BOOK, { content: undefined, tokenizerVersion: 1, updatedAt: 2_000 })] },
			V2,
		);
		const [row] = await db
			.select({ v: syncBooks.tokenizerVersion })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, V2_BOOK)));
		expect(row?.v).toBe(2);
		// The tokenizer fixes what a word position means, so it changes only with a new revision.
		await push(
			{ books: [book(V2_BOOK, { content: "Hello again", tokenizerVersion: 1, updatedAt: 3_000 })] },
			V2,
		);
		const [after] = await db
			.select({ v: syncBooks.tokenizerVersion })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, V2_BOOK)));
		expect(after?.v).toBe(2);
	});

	test("a shared copy of a v2 book stays v2 and is withheld from the recipient's 2.1 client", async () => {
		await push({ books: [book(V2_BOOK, { tokenizerVersion: 2 })] }, V2);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: userId,
				sourceBookId: V2_BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		expect(copy.created).toBe(true);
		expect((await pull({}, friend)).books).toEqual([]);
		const [received] = (await pull(V2, friend)).books;
		expect(received).toMatchObject({ bookId: copy.bookId, tokenizerVersion: 2 });
	});

	describe("identity revisions", () => {
		const REVS = { "X-Sync-Capabilities": "book-revisions" };
		const IDENTITY_MAP = { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] };
		const raise = (contentRev: number, overrides: Partial<SyncBook> = {}) =>
			book(V1_BOOK, {
				contentRev,
				revisionMap: { ...IDENTITY_MAP, fromRev: contentRev - 1 },
				updatedAt: 1_000 + contentRev,
				...overrides,
			});
		// "Hello there world": the second word is new.
		const changed = (contentRev: number) =>
			raise(contentRev, {
				content: "Hello there world",
				fileSize: 17,
				wordCount: 3,
				revisionMap: {
					fromRev: contentRev - 1,
					runs: [
						{ from: 0, to: 0, length: 1 },
						{ from: 1, to: 2, length: 1 },
					],
				},
			});

		async function revs() {
			const [row] = await db
				.select({ contentRev: syncBooks.contentRev, textRev: syncBooks.textRev })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, V1_BOOK)));
			return row;
		}

		test("one that keeps the text leaves the text revision and still reaches a 2.2 client", async () => {
			await push({ books: [book(V1_BOOK)], highlights: [highlight(V1_BOOK)] });
			await push({ books: [raise(2)], highlights: [highlight(V1_BOOK)] }, REVS);
			await push({ books: [raise(3)], highlights: [highlight(V1_BOOK)] }, REVS);
			expect(await revs()).toEqual({ contentRev: 3, textRev: 1 });

			const legacy = await pull();
			expect(legacy.books).toEqual([
				expect.objectContaining({ bookId: V1_BOOK, content: "Hello world", textRev: 1 }),
			]);
			expect(legacy.highlights.map((h) => h.bookId)).toEqual([V1_BOOK]);
			expect(legacy.withheldBookCount).toBe(0);
		});

		test("a 2.2 client's position, highlights and bookmarks land on it both ways", async () => {
			await push({ books: [book(V1_BOOK)], highlights: [highlight(V1_BOOK)] });
			await push({ books: [raise(2)], highlights: [highlight(V1_BOOK)] }, REVS);

			await push({
				books: [book(V1_BOOK, { content: undefined, wordPosition: 1, updatedAt: 5_000 })],
				highlights: [{ ...highlight(V1_BOOK), color: "pink", updatedAt: 5_000 }],
				bookmarks: [mark(V1_BOOK)],
			});
			const after = await pull(REVS);
			expect(after.books[0]).toMatchObject({ wordPosition: 1, updatedAt: 5_000, contentRev: 2 });
			expect(after.highlights).toEqual([expect.objectContaining({ color: "pink", startWord: 0 })]);
			expect(after.bookmarks).toEqual([expect.objectContaining({ word: 1 })]);

			// Its pull is the whole state of the book, so what it omits is deleted. An empty
			// list it also sends with highlight sync off, so that deletes nothing, and its
			// last highlight deleted comes back on its next pull (LESE-248).
			await push({
				books: [book(V1_BOOK, { content: undefined })],
				highlights: [{ ...highlight(V1_BOOK), highlightId: "other" }],
			});
			expect(await liveRows(syncHighlights)).toEqual([V1_BOOK]);
			expect(
				(await pull(REVS)).highlights.filter((h) => !h.deleted).map((h) => h.highlightId),
			).toEqual(["other"]);
		});

		test("one that changes the text withholds the book from a 2.2 client, as before", async () => {
			await push({ books: [book(V1_BOOK)] });
			await push({ books: [changed(2)] }, REVS);
			await push(
				{
					books: [
						raise(3, {
							content: "Hello there world",
							fileSize: 17,
							wordCount: 3,
							revisionMap: { fromRev: 2, runs: [{ from: 0, to: 0, length: 3 }] },
						}),
					],
				},
				REVS,
			);
			expect(await revs()).toEqual({ contentRev: 3, textRev: 2 });
			const legacy = await pull();
			expect(legacy.books).toEqual([]);
			expect(legacy.withheldBookCount).toBe(1);
		});

		test("a version 2 count of the same text withholds the book from a 2.2 client, its data landing on the same words", async () => {
			const AND_WORLD = "Hello & world";
			const V2_CAPS = { "X-Sync-Capabilities": "book-revisions,tokenizer:v2" };
			const v1 = (overrides: Partial<SyncBook> = {}) =>
				book(V1_BOOK, { content: AND_WORLD, fileSize: 13, wordCount: 2, ...overrides });
			const atHello = { ...mark(V1_BOOK), word: 0 };
			const fromHello = { ...sitting(V1_BOOK), endWord: 0 };
			await push({
				books: [v1({ wordPosition: 0 })],
				highlights: [{ ...highlight(V1_BOOK), startWord: 1, endWord: 1, text: "world" }],
				bookmarks: [atHello],
				readingSessions: [fromHello],
			});
			// Version 2 counts "&": "world" moves from word 1 to word 2.
			const recount = {
				fromRev: 1,
				runs: [
					{ from: 0, to: 0, length: 1 },
					{ from: 1, to: 2, length: 1 },
				],
			};
			const onlyNew = { ...mark(V1_BOOK), bookmarkId: "m-new", word: 2, updatedAt: 2_000 };
			await push(
				{
					books: [
						v1({
							contentRev: 2,
							tokenizerVersion: 2,
							wordCount: 3,
							wordPosition: 0,
							updatedAt: 2_000,
							revisionMap: recount,
						}),
					],
					highlights: [
						{ ...highlight(V1_BOOK), startWord: 2, endWord: 2, text: "world", updatedAt: 2_000 },
					],
					bookmarks: [{ ...atHello, updatedAt: 2_000 }, onlyNew],
					readingSessions: [{ ...fromHello, updatedAt: 2_000 }],
				},
				V2_CAPS,
			);
			expect(await revs()).toEqual({ contentRev: 2, textRev: 2 });

			const legacy = await pull();
			expect(legacy.books).toEqual([]);
			expect(legacy.withheldBookCount).toBe(1);
			expect(legacy.highlights).toEqual([]);
			expect(legacy.bookmarks).toEqual([]);
			expect(legacy.readingSessions).toEqual([]);

			// The 2.2 client still holds revision 1: it reads on to "world" and pushes in its words.
			await push({
				books: [v1({ content: undefined, wordPosition: 1, updatedAt: 5_000 })],
				highlights: [
					{ ...highlight(V1_BOOK), startWord: 1, endWord: 1, color: "pink", updatedAt: 5_000 },
				],
				bookmarks: [{ ...atHello, word: 1, updatedAt: 5_000 }],
				readingSessions: [{ ...fromHello, endWord: 1, updatedAt: 5_000 }],
			});
			const current = await pull(V2_CAPS);
			expect(current.books[0]).toMatchObject({
				contentRev: 2,
				tokenizerVersion: 2,
				content: AND_WORLD,
				wordPosition: 2,
			});
			expect(current.highlights).toEqual([
				expect.objectContaining({ startWord: 2, endWord: 2, color: "pink" }),
			]);
			expect(current.bookmarks).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ bookmarkId: atHello.bookmarkId, word: 2 }),
					expect.objectContaining({ bookmarkId: "m-new", word: 2 }),
				]),
			);
			expect(current.readingSessions).toEqual([
				expect.objectContaining({ startWord: 0, endWord: 2 }),
			]);
		});

		test("a map of one full run whose text differs is a text change", async () => {
			await push({ books: [book(V1_BOOK)] });
			await push({ books: [raise(2, { content: "Hello, world!", fileSize: 13 })] }, REVS);
			expect(await revs()).toEqual({ contentRev: 2, textRev: 2 });
			expect((await pull()).books).toEqual([]);
		});

		test("a device that holds the current text revision is sent no text and no maps", async () => {
			await push({ books: [book(V1_BOOK)] });
			await push({ books: [changed(2)] }, REVS);
			await push(
				{
					books: [
						raise(3, {
							content: "Hello there world",
							fileSize: 17,
							wordCount: 3,
							revisionMap: { fromRev: 2, runs: [{ from: 0, to: 0, length: 3 }] },
						}),
					],
				},
				REVS,
			);

			const atTextRev = await pull({
				...REVS,
				"X-Sync-Have": V1_BOOK,
				"X-Sync-Have-Revs": `${V1_BOOK}@2`,
			});
			expect(atTextRev.books[0]).toMatchObject({ contentRev: 3, textRev: 2 });
			expect(atTextRev.books[0]?.content).toBeUndefined();
			expect(atTextRev.books[0]?.revisionMaps).toBeUndefined();

			const beforeIt = await pull({ ...REVS, "X-Sync-Have": V1_BOOK });
			expect(beforeIt.books[0]?.content).toBe("Hello there world");
			expect(beforeIt.books[0]?.revisionMaps?.map((m) => m.fromRev)).toEqual([1, 2]);
		});

		test("a shared copy keeps the owner's text revision", async () => {
			await push({ books: [book(V1_BOOK)] });
			await push({ books: [raise(2)] }, REVS);
			const copy = await db.transaction((tx) =>
				copyBookForUser(tx, {
					sourceUserId: userId,
					sourceBookId: V1_BOOK,
					recipientId: friend,
					via: "share",
				}),
			);
			expect((await pull({}, friend)).books).toEqual([
				expect.objectContaining({ bookId: copy.bookId, contentRev: 2, textRev: 1 }),
			]);
		});

		async function shareToFriend() {
			const copy = await db.transaction((tx) =>
				copyBookForUser(tx, {
					sourceUserId: userId,
					sourceBookId: V1_BOOK,
					recipientId: friend,
					via: "share",
				}),
			);
			return copy.bookId;
		}

		async function friendRevs(bookId: string) {
			const [row] = await db
				.select({ contentRev: syncBooks.contentRev, textRev: syncBooks.textRev })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, friend), eq(syncBooks.bookId, bookId)));
			return row;
		}

		// What a 2.2 device pushes when it replaces the first revision's text.
		const REPLACED = { content: "Hello, world!", fileSize: 13, updatedAt: 1_500 };

		test("a shared copy of a book whose text changed keeps that text revision", async () => {
			await push({ books: [book(V1_BOOK)] });
			await push({ books: [changed(2)] }, REVS);
			const copyId = await shareToFriend();
			expect(await friendRevs(copyId)).toEqual({ contentRev: 2, textRev: 2 });
			expect((await pull({}, friend)).books).toEqual([]);
		});

		test("a copy raised to the owner's identity revision still reaches the friend's 2.2 client", async () => {
			await push({ books: [book(V1_BOOK)] });
			const copyId = await shareToFriend();
			await push({ books: [raise(2)] }, REVS);
			await pull({ ...REVS, "X-Sync-Have": copyId }, friend);
			expect(await friendRevs(copyId)).toEqual({ contentRev: 2, textRev: 1 });
			expect((await pull({}, friend)).books.map((b) => b.bookId)).toEqual([copyId]);
		});

		test("a copy whose first revision holds other text counts the owner's identity raise as a text change", async () => {
			await push({ books: [book(V1_BOOK)] });
			const copyId = await shareToFriend();
			await push({ books: [book(V1_BOOK, REPLACED)] });
			await push({ books: [raise(2, REPLACED)] }, REVS);
			expect(await revs()).toEqual({ contentRev: 2, textRev: 1 });

			const raised = await pull({ ...REVS, "X-Sync-Have": copyId }, friend);
			expect(raised.books[0]).toMatchObject({
				contentRev: 2,
				textRev: 2,
				content: "Hello, world!",
			});
			expect(await friendRevs(copyId)).toEqual({ contentRev: 2, textRev: 2 });
			expect((await pull({}, friend)).books).toEqual([]);
		});

		test("a copy past a replaced first text stays withheld through the owner's next identity raise", async () => {
			await push({ books: [book(V1_BOOK)] });
			const pulled = await shareToFriend();
			await push({ books: [book(V1_BOOK, REPLACED)] });
			await push({ books: [raise(2, REPLACED)] }, REVS);
			await pull({ ...REVS, "X-Sync-Have": pulled }, friend);
			await push({ books: [raise(3, REPLACED)] }, REVS);
			await pull({ ...REVS, "X-Sync-Have": pulled }, friend);
			expect(await friendRevs(pulled)).toEqual({ contentRev: 3, textRev: 2 });
			expect((await pull({}, friend)).books).toEqual([]);

			await wipe();
			await push({ books: [book(V1_BOOK)] });
			const pushed = await shareToFriend();
			await push({ books: [book(V1_BOOK, REPLACED)] });
			await push({ books: [raise(2, REPLACED)] }, REVS);
			await pull({ ...REVS, "X-Sync-Have": pushed }, friend);
			await push({ books: [raise(3, REPLACED)] }, REVS);
			await push(
				{ books: [raise(3, { ...REPLACED, bookId: pushed, revisionMap: undefined })] },
				REVS,
				friend,
			);
			expect(await friendRevs(pushed)).toEqual({ contentRev: 3, textRev: 2 });
			expect((await pull({}, friend)).books).toEqual([]);
		});

		test("a copy that catches up by its own push takes the owner's text revision only onto the text it held", async () => {
			await push({ books: [book(V1_BOOK)] });
			const sameText = await shareToFriend();
			await push({ books: [raise(2)] }, REVS);
			await push({ books: [raise(2, { bookId: sameText, revisionMap: undefined })] }, REVS, friend);
			expect(await friendRevs(sameText)).toEqual({ contentRev: 2, textRev: 1 });

			await wipe();
			await push({ books: [book(V1_BOOK)] });
			const otherText = await shareToFriend();
			await push({ books: [book(V1_BOOK, REPLACED)] });
			await push({ books: [raise(2, REPLACED)] }, REVS);
			await push(
				{ books: [raise(2, { ...REPLACED, bookId: otherText, revisionMap: undefined })] },
				REVS,
				friend,
			);
			expect(await friendRevs(otherText)).toEqual({ contentRev: 2, textRev: 2 });
		});

		test("today's traffic is unchanged: every v1 book at the first revision reaches a 2.2 client", async () => {
			await seedMixedLibrary();
			const [row] = await db
				.select({ textRev: syncBooks.textRev })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, V1_BOOK)));
			expect(row?.textRev).toBe(1);
			const legacy = await pull();
			expect(legacy.books).toEqual([
				expect.objectContaining({ bookId: V1_BOOK, contentRev: 1, textRev: 1 }),
			]);
			expect(legacy.withheldBookCount).toBe(1);
		});
	});
});
