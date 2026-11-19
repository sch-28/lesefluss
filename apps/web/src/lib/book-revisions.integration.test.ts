// @vitest-environment node
//
// Book revisions and content compare-and-set against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	type BookRevisionMap,
	type SyncBook,
	type SyncHighlight,
	type SyncPayload,
	type SyncResponse,
	translateThroughRevisions,
} from "@lesefluss/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookCopy, syncBookRevisions, syncBooks, syncHighlights } from "~/db/schema";
import { revisionMapBytes, revisionMapsBetween } from "~/lib/book-revisions";
import { copyBookForUser } from "~/lib/social/copy-book";
import { upsertSyncBooks } from "~/lib/sync-book-upsert";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
// More pushes than the per-user sync limit allows in a minute.
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "book-revisions" };
const BOOK = "cccc0003";
const REV1_TEXT = "one two three four five";
const REV2_TEXT = "one two inserted three five six";
// "four" was dropped, "inserted" and "six" added.
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 1 },
		{ from: 4, to: 4, length: 1 },
	],
};

describe.skipIf(!hasDb)("book revisions (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const userId = `test-revs-a-${run}`;
	const friend = `test-revs-b-${run}`;
	const all = [userId, friend];
	const origin = { originUserId: userId, originBookId: BOOK };

	async function wipe() {
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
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
		books: SyncBook[],
		headers: Record<string, string> = {},
		as = userId,
		highlights: SyncHighlight[] = [],
	) {
		const payload: SyncPayload = {
			books,
			settings: null,
			highlights,
			glossaryEntries: [],
			series: [],
			readingSessions: [],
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

	function book(overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "Revised",
			author: null,
			fileSize: REV1_TEXT.length,
			wordCount: 5,
			wordPosition: 0,
			content: REV1_TEXT,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	const rev2 = (overrides: Partial<SyncBook> = {}) =>
		book({
			content: REV2_TEXT,
			fileSize: REV2_TEXT.length,
			wordCount: 6,
			contentRev: 2,
			revisionMap: REV2_MAP,
			updatedAt: 2_000,
			...overrides,
		});

	async function stored(bookId = BOOK, as = userId) {
		const [row] = await db
			.select({
				content: syncBooks.content,
				contentRev: syncBooks.contentRev,
				tokenizerVersion: syncBooks.tokenizerVersion,
				wordCount: syncBooks.wordCount,
				fileSize: syncBooks.fileSize,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return row;
	}

	test("the owner's new revision replaces the content and stores its map", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		expect(await stored()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		const maps = await db
			.select()
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, userId));
		expect(maps).toMatchObject([{ originBookId: BOOK, rev: 2, fromRev: 1, runs: REV2_MAP.runs }]);
	});

	test("old-revision positions translate through the stored map", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		const maps = await revisionMapsBetween(db, origin, 1, 2);
		expect(maps).toHaveLength(1);
		const through = (position: number) =>
			translateThroughRevisions(
				(maps ?? []).map((runs) => ({ runs })),
				position,
			);
		expect(through(2)).toEqual({ position: 3, exact: true }); // "three"
		expect(through(4)).toEqual({ position: 4, exact: true }); // "five"
		expect(through(3).exact).toBe(false); // "four" is gone
		expect(await revisionMapsBetween(db, origin, 1, 3)).toBeNull();
	});

	test("an old client pushing older content over a newer revision is rejected", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		// A 2.x client still holding revision 1 re-uploads it with a newer stamp.
		await push([book({ content: "stale text", tokenizerVersion: 2, updatedAt: 9_000 })]);
		const rev2Row = {
			content: REV2_TEXT,
			contentRev: 2,
			tokenizerVersion: 1,
			wordCount: 6,
			fileSize: REV2_TEXT.length,
		};
		expect(await stored()).toMatchObject(rev2Row);
		// Its position-only pushes leave the revision's count and size alone too.
		await push([book({ content: undefined, updatedAt: 9_200 })]);
		expect(await stored()).toMatchObject(rev2Row);
		// A client that does declare revisions but holds revision 1 is held back the same way.
		await push([book({ content: "stale text", contentRev: 1, updatedAt: 9_500 })], REVS);
		expect(await stored()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("the upsert itself never lets lower-revision content win", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		await db.transaction((tx) =>
			upsertSyncBooks(
				tx,
				userId,
				[book({ content: "stale text", tokenizerVersion: 2, updatedAt: 9_000 })],
				new Map(),
			),
		);
		expect(await stored()).toMatchObject({
			content: REV2_TEXT,
			contentRev: 2,
			tokenizerVersion: 1,
			wordCount: 6,
		});
	});

	test("a revision the server cannot place is refused", async () => {
		await push([book()], REVS);
		// No map.
		await push([rev2({ revisionMap: undefined })], REVS);
		// A map from a revision the book does not have.
		await push([rev2({ contentRev: 3, revisionMap: { ...REV2_MAP, fromRev: 2 } })], REVS);
		// A map that does not start at the revision before.
		await push([rev2({ revisionMap: { ...REV2_MAP, fromRev: 5 } })], REVS);
		// A map pointing past the new text, or text with no word count to bound it.
		await push([rev2({ wordCount: 2 })], REVS);
		await push([rev2({ wordCount: null })], REVS);
		// A word count the text cannot hold.
		await push([rev2({ wordCount: 1_000 })], REVS);
		// A map with no surviving word, which would pile every anchor onto word 0.
		await push([rev2({ revisionMap: { fromRev: 1, runs: [] } })], REVS);
		// The refused text's size and count do not land on the row either.
		expect(await stored()).toMatchObject({
			content: REV1_TEXT,
			contentRev: 1,
			wordCount: 5,
			fileSize: REV1_TEXT.length,
		});
		// A client that does not declare revisions pushes first-revision content,
		// which replaces content of the same revision as it always did.
		await push([rev2()]);
		expect(await stored()).toMatchObject({ contentRev: 1 });
		expect(await revisionMapsBetween(db, origin, 1, 2)).toBeNull();
	});

	test("a revision's text is fixed once recorded", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		await push([rev2({ content: "other text entirely", updatedAt: 3_000 })], REVS);
		// Not even the same text with another tokenizer version.
		await push([rev2({ tokenizerVersion: 2, updatedAt: 3_500 })], REVS);
		expect(await stored()).toMatchObject({
			content: REV2_TEXT,
			contentRev: 2,
			tokenizerVersion: 1,
			wordCount: 6,
		});
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: userId,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await push([rev2({ bookId: copy.bookId, content: "forged", updatedAt: 3_000 })], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("a map is recorded only with content the push actually stores", async () => {
		await push([book()], REVS);
		await push([rev2({ deleted: true })], REVS);
		expect(await revisionMapsBetween(db, origin, 1, 2)).toBeNull();
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
	});

	test("two entries for one book in a push are never judged as a revision", async () => {
		await push([book()], REVS);
		// Different merge groups, so the upsert writes them in separate statements.
		await push([rev2(), rev2({ content: "other text entirely", description: "Other" })], REVS);
		expect(await revisionMapsBetween(db, origin, 1, 2)).toBeNull();
		expect(await stored()).toMatchObject({ contentRev: 1 });
	});

	test("a push from a client that cannot see a revised book leaves its highlights alive", async () => {
		const mark: SyncHighlight = {
			highlightId: "h-revised",
			bookId: BOOK,
			startWord: 0,
			startCharInWord: 0,
			endWord: 1,
			endCharInWord: 3,
			color: "yellow",
			note: null,
			text: "one two",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
		await push([book()], REVS, userId, [mark]);
		await push([rev2()], REVS, userId, [mark]);
		await push([]);
		const live = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, userId), eq(syncHighlights.deleted, false)));
		expect(live).toEqual([{ id: "h-revised" }]);
	});

	test("a copy cannot introduce a revision of its origin but takes one the owner made", async () => {
		await push([book()], REVS);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: userId,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await push([rev2({ bookId: copy.bookId })], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV1_TEXT, contentRev: 1 });

		await push([rev2()], REVS);
		await push([rev2({ bookId: copy.bookId, revisionMap: undefined })], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("a copy still on the first revision takes the owner's next one only with its text and version", async () => {
		await push([book()], REVS);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: userId,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await push([rev2()], REVS);
		const caughtUp = (overrides: Partial<SyncBook>) =>
			rev2({ bookId: copy.bookId, revisionMap: undefined, ...overrides });

		await push([caughtUp({ content: "one two forged three five six" })], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		await push([caughtUp({ tokenizerVersion: 2 })], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({
			content: REV1_TEXT,
			contentRev: 1,
			tokenizerVersion: 1,
		});
		await push([caughtUp({})], REVS, friend);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("a map is charged the bytes its stored form counts against the quota", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		const [row] = await db
			.select({
				revision: syncBookRevisions,
				bytes: sql<number>`octet_length(${syncBookRevisions.runs}::text)`,
			})
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, userId));
		expect(row).toBeDefined();
		if (!row) return;
		expect(revisionMapBytes([{ ...row.revision, bookId: BOOK }]).get(BOOK)).toBe(row.bytes);
	});

	test("a new revision whose map does not fit the quota is stored without it", async () => {
		await push([book()], REVS);
		// Room for the longer text, not for the map that comes with it.
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(REV2_TEXT.length + 10));
		try {
			const res = await syncHandlers.POST({
				request: new Request("https://lesefluss.test/api/sync", {
					method: "POST",
					headers: { "Content-Type": "application/json", ...REVS },
					body: JSON.stringify({
						books: [rev2()],
						settings: null,
						highlights: [],
						glossaryEntries: [],
						series: [],
						readingSessions: [],
					} satisfies SyncPayload),
				}),
				context: { user: { id: userId } },
			});
			expect(res.status).toBe(413);
		} finally {
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "");
		}
		expect(await stored()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		const maps = await db
			.select()
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, userId));
		expect(maps).toEqual([]);
	});

	test("anchors counted by another tokenizer than the stored text's are left out", async () => {
		await push([book({ tokenizerVersion: 1 })], REVS);
		const anchor: SyncHighlight = {
			highlightId: "h-other-tokenizer",
			bookId: BOOK,
			startWord: 2,
			startCharInWord: 0,
			endWord: 2,
			endCharInWord: 5,
			color: "yellow",
			note: null,
			text: "three",
			deleted: false,
			createdAt: 2_000,
			updatedAt: 2_000,
		};
		const res = await push(
			[book({ content: undefined, tokenizerVersion: 2, contentRev: 1, updatedAt: 2_000 })],
			REVS,
			userId,
			[anchor],
		);
		const body = (await res.json()) as { unplacedAnchorBookIds?: string[] };
		expect(body.unplacedAnchorBookIds).toEqual([BOOK]);
		const highlights = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(eq(syncHighlights.userId, userId));
		expect(highlights).toEqual([]);
	});

	describe("anchors pushed with a revision whose content the quota refuses", () => {
		const ahead: SyncHighlight = {
			highlightId: "h-ahead",
			bookId: BOOK,
			startWord: 3,
			startCharInWord: 0,
			endWord: 3,
			endCharInWord: 4,
			color: "yellow",
			note: null,
			text: "three",
			deleted: false,
			createdAt: 2_000,
			updatedAt: 2_000,
		};

		async function pushOverQuota(books: SyncBook[]) {
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "1");
			try {
				const res = await syncHandlers.POST({
					request: new Request("https://lesefluss.test/api/sync", {
						method: "POST",
						headers: { "Content-Type": "application/json", ...REVS },
						body: JSON.stringify({
							books,
							settings: null,
							highlights: [ahead],
							glossaryEntries: [],
							series: [],
							readingSessions: [],
						} satisfies SyncPayload),
					}),
					context: { user: { id: userId } },
				});
				expect(res.status).toBe(413);
				return (await res.json()) as { stamps?: { unplacedAnchorBookIds?: string[] } };
			} finally {
				vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "");
			}
		}

		async function liveHighlights() {
			return db
				.select({ id: syncHighlights.highlightId })
				.from(syncHighlights)
				.where(and(eq(syncHighlights.userId, userId), eq(syncHighlights.deleted, false)));
		}

		test("over a stored first revision, the anchors are left out and the position stays", async () => {
			await push([book({ wordPosition: 2 })], REVS);
			const body = await pushOverQuota([rev2({ wordPosition: 3 })]);
			expect(body.stamps?.unplacedAnchorBookIds).toEqual([BOOK]);
			const [row] = await db
				.select({ contentRev: syncBooks.contentRev, wordPosition: syncBooks.wordPosition })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, BOOK)));
			expect(row).toEqual({ contentRev: 1, wordPosition: 2 });
			expect(await liveHighlights()).toEqual([]);
		});

		test("with no stored row, the anchors are left out as well", async () => {
			const body = await pushOverQuota([rev2({ wordPosition: 3 })]);
			expect(body.stamps?.unplacedAnchorBookIds).toEqual([BOOK]);
			expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
			expect(await liveHighlights()).toEqual([]);
		});
	});

	test("a copy of a revised book carries its revision", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: userId,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		expect(await stored(copy.bookId, friend)).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("a revised book is withheld from a client that cannot read revisions", async () => {
		await push([book()], REVS);
		await push([rev2()], REVS);
		expect((await pull()).books).toEqual([]);
		const [received] = (await pull(REVS)).books;
		expect(received).toMatchObject({ bookId: BOOK, contentRev: 2, content: REV2_TEXT });
	});

	test("a first-revision book syncs as before", async () => {
		await push([book()]);
		const [received] = (await pull()).books;
		expect(received).toMatchObject({ bookId: BOOK, contentRev: 1, content: REV1_TEXT });
		expect(await revisionMapsBetween(db, origin, 1, 1)).toEqual([]);
	});
});
