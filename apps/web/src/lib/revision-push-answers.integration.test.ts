// @vitest-environment node
//
// What a push that introduces a revision is told back (LESE-109.3, LESE-109.4):
// the revisions the server recorded, the ones it refused with why, and the
// copy flag on pull. Skipped when DATABASE_URL is unset; point it at a
// throwaway database.
import { randomUUID } from "node:crypto";
import {
	BOOK_FORMAT_VERSION,
	type BookRevisionMap,
	type SyncBook,
	type SyncPayload,
	type SyncPushStamps,
	type SyncResponse,
	serializeBookMarkup,
	type TextOffset,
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
	syncHighlights,
	syncReadingSessions,
} from "~/db/schema";
import { purgeCloudData } from "~/lib/account-deletion";
import { copyBookForUser } from "~/lib/social/copy-book";
import { purgeBookTombstones } from "~/lib/sync-tombstone-purge";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" };
const RELEASED = { "X-Sync-Capabilities": "tokenizer:v2" };
const BOOK = "ffff0109";
const REV1_TEXT = "one two three four five";
const REV2_TEXT = "one two inserted three five six";
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 1 },
		{ from: 4, to: 4, length: 1 },
	],
};
const IDENTITY_MAP: BookRevisionMap = { fromRev: 1, runs: [{ from: 0, to: 0, length: 5 }] };

describe.skipIf(!hasDb)("revision push answers (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-answers-a-${run}`;
	const friend = `test-answers-b-${run}`;
	const all = [owner, friend];

	async function wipe() {
		await db.delete(syncReadingSessions).where(inArray(syncReadingSessions.userId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncBookmarks).where(inArray(syncBookmarks.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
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
		as = owner,
		headers: Record<string, string> = APP,
		anchors: Partial<Pick<SyncPayload, "highlights" | "bookmarks" | "readingSessions">> = {},
	): Promise<Partial<SyncPushStamps>> {
		const payload: SyncPayload = {
			books,
			settings: null,
			glossaryEntries: [],
			series: [],
			highlights: [],
			readingSessions: [],
			...anchors,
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
		return res.status === 204 ? {} : ((await res.json()) as SyncPushStamps);
	}

	async function pull(as = owner, headers: Record<string, string> = APP): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	const book = (overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId: BOOK,
		title: "Answers",
		author: null,
		fileSize: REV1_TEXT.length,
		wordCount: 5,
		wordPosition: 0,
		content: REV1_TEXT,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1_000,
		...overrides,
	});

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

	async function row(as = owner, bookId = BOOK) {
		const [found] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return found;
	}

	const copyFor = (recipientId: string, sourceBookId = BOOK) =>
		db.transaction((tx) =>
			copyBookForUser(tx, { sourceUserId: owner, sourceBookId, recipientId, via: "share" }),
		);

	describe("a revision the server records", () => {
		test("is listed as admitted at its revision", async () => {
			await push([book()]);
			const answer = await push([rev2()]);
			expect(answer.admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
			expect(answer.refusedRevisions).toBeUndefined();
			expect(await row()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});

		test("that keeps the text is admitted, keeps its text revision and reaches a 2.2 client plain", async () => {
			await push([book()]);
			const markup = serializeBookMarkup({
				formatVersion: BOOK_FORMAT_VERSION,
				blocks: [{ kind: "paragraph", start: 0 as TextOffset, end: 23 as TextOffset }],
				marks: [{ type: "em", start: 4 as TextOffset, end: 7 as TextOffset }],
				headings: [],
				chapters: [],
				imageAnchors: [],
				pageBreaks: [],
			});
			const answer = await push([
				book({ contentRev: 2, revisionMap: IDENTITY_MAP, markup, updatedAt: 2_000 }),
			]);
			expect(answer.admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
			expect(await row()).toMatchObject({ contentRev: 2, textRev: 1 });

			const legacy = await pull(owner, { "X-Sync-Capabilities": "tokenizer:v2" });
			expect(legacy.withheldBookCount).toBe(0);
			const plain = legacy.books.find((b) => b.bookId === BOOK);
			expect(plain).toMatchObject({ content: REV1_TEXT, textRev: 1 });
			expect(plain?.markup).toBeUndefined();
			const styled = (await pull()).books.find((b) => b.bookId === BOOK)?.markup;
			expect(JSON.parse(styled ?? "null")).toEqual(JSON.parse(markup));
		});

		test("pushed again by the device that made it is neither admitted nor refused", async () => {
			await push([book()]);
			await push([rev2()]);
			const answer = await push([rev2({ updatedAt: 3_000 })]);
			expect(answer.admittedRevisions).toBeUndefined();
			expect(answer.refusedRevisions).toBeUndefined();
		});

		test("a plain push of a book is told nothing about revisions", async () => {
			const answer = await push([book()]);
			expect(answer.admittedRevisions).toBeUndefined();
			expect(answer.refusedRevisions).toBeUndefined();
		});
	});

	describe("a revision the server refuses", () => {
		test("that another device already introduced is revision-taken, and the stored text stays", async () => {
			await push([book()]);
			await push([rev2()]);
			const other = "one two other three five six";
			const answer = await push([
				rev2({ content: other, fileSize: other.length, updatedAt: 3_000 }),
			]);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "revision-taken" }]);
			expect(answer.admittedRevisions).toBeUndefined();
			expect(await row()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});

		test("from an older revision than the stored one is revision-taken", async () => {
			await push([book()]);
			await push([rev2()]);
			await push([
				book({
					content: "one two inserted three five six seven",
					wordCount: 7,
					contentRev: 3,
					revisionMap: { fromRev: 2, runs: [{ from: 0, to: 0, length: 6 }] },
					updatedAt: 3_000,
				}),
			]);
			const answer = await push([rev2({ updatedAt: 4_000 })]);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "revision-taken" }]);
			expect(await row()).toMatchObject({ contentRev: 3 });
		});

		test("leaves the stored position, highlights and bookmarks where they were", async () => {
			const anchorsAt = (word: number, updatedAt: number) => ({
				highlights: [
					{
						highlightId: "h1",
						bookId: BOOK,
						startWord: word,
						startCharInWord: 0,
						endWord: word,
						endCharInWord: 1,
						color: "yellow" as const,
						note: null,
						deleted: false,
						createdAt: 1,
						updatedAt,
					},
				],
				bookmarks: [
					{
						bookmarkId: "m1",
						bookId: BOOK,
						word,
						label: null,
						deleted: false,
						createdAt: 1,
						updatedAt,
					},
				],
			});
			await push([book({ wordPosition: 3 })], owner, APP, anchorsAt(3, 1_000));
			// The pushing device counted every anchor in the revision it hoped for: "three" moved to 4.
			const answer = await push(
				[
					rev2({
						wordPosition: 4,
						revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 9 }] },
					}),
				],
				owner,
				APP,
				anchorsAt(4, 2_000),
			);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "invalid-map" }]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1, wordPosition: 3 });
			const [highlight] = await db
				.select()
				.from(syncHighlights)
				.where(eq(syncHighlights.userId, owner));
			const [bookmark] = await db
				.select()
				.from(syncBookmarks)
				.where(eq(syncBookmarks.userId, owner));
			expect([highlight?.startWord, bookmark?.word]).toEqual([3, 3]);
		});

		test("whose map does not fit the stored text is invalid-map", async () => {
			await push([book()]);
			const answer = await push([
				rev2({ revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 9 }] } }),
			]);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "invalid-map" }]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("from a shared copy's holder is not-owner, and the copy keeps its text", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			const answer = await push([rev2({ bookId: copy.bookId })], friend);
			expect(answer.refusedRevisions).toEqual([{ bookId: copy.bookId, reason: "not-owner" }]);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("is not stopped by a holder who replaced the copy's text", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			const junk = "zebra";
			await push(
				[
					book({
						bookId: copy.bookId,
						content: junk,
						fileSize: junk.length,
						wordCount: 1,
						updatedAt: Date.now() + 60_000,
					}),
				],
				friend,
			);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, wordCount: 5 });

			const answer = await push([rev2()]);
			expect(answer.admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
		});

		test("is not stopped by a holder who sends two entries of the copy with another text", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			const junk = book({
				bookId: copy.bookId,
				content: "zebra",
				fileSize: 5,
				wordCount: 1,
				updatedAt: Date.now() + 60_000,
			});
			await push([junk, { ...junk, description: "another statement" }], friend);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, wordCount: 5 });

			expect((await push([rev2()])).admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
		});

		test("is not stopped by a holder who clears the copy's text through a series and sends another", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			const later = Date.now() + 60_000;
			await push(
				[book({ bookId: copy.bookId, content: undefined, seriesId: "deadbeef", updatedAt: later })],
				friend,
			);
			await push(
				[
					book({
						bookId: copy.bookId,
						content: "zebra",
						fileSize: 5,
						wordCount: 1,
						updatedAt: later + 1,
					}),
				],
				friend,
			);
			expect((await row(friend, copy.bookId))?.content).not.toBe("zebra");

			expect((await push([rev2()])).admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
		});

		test("that keeps too little of what the copies read is shared-text", async () => {
			await push([book()]);
			await copyFor(friend);
			const wholesale = "one two quite another book entirely";
			const answer = await push([
				rev2({
					content: wholesale,
					fileSize: wholesale.length,
					wordCount: 6,
					revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] },
				}),
			]);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "shared-text" }]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("from a first text replaced after sharing is shared-text, judged by the copies' words", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			const replaced = "alpha beta gamma delta epsilon";
			await push([book({ content: replaced, fileSize: replaced.length, updatedAt: 1_500 })]);
			expect(await row()).toMatchObject({ content: replaced, contentRev: 1 });

			const answer = await push([
				book({
					content: replaced,
					fileSize: replaced.length,
					contentRev: 2,
					revisionMap: IDENTITY_MAP,
					updatedAt: 2_000,
				}),
			]);
			expect(answer.refusedRevisions).toEqual([{ bookId: BOOK, reason: "shared-text" }]);
			expect(await row()).toMatchObject({ contentRev: 1 });
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("from a first text that differs from the copies' only in case and punctuation is admitted", async () => {
			await push([book()]);
			await copyFor(friend);
			const recased = "One, Two: three four FIVE!";
			await push([book({ content: recased, fileSize: recased.length, updatedAt: 1_500 })]);
			const answer = await push([
				book({
					content: recased,
					fileSize: recased.length,
					contentRev: 2,
					revisionMap: IDENTITY_MAP,
					updatedAt: 2_000,
				}),
			]);
			expect(answer.admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
		});

		test("past the push's shared checks is check-later, and the next push takes it", async () => {
			const ids = ["ffff0201", "ffff0202", "ffff0203", "ffff0204"];
			await push(ids.map((bookId) => book({ bookId })));
			for (const bookId of ids) await copyFor(friend, bookId);
			const answer = await push(ids.map((bookId) => rev2({ bookId })));
			expect(answer.refusedRevisions).toEqual([{ bookId: ids[3], reason: "check-later" }]);
			expect(answer.admittedRevisions).toHaveLength(3);

			const later = await push([rev2({ bookId: ids[3], updatedAt: 3_000 })]);
			expect(later.admittedRevisions).toEqual([{ bookId: ids[3], contentRev: 2 }]);
		});
	});

	describe("a shared copy whose row is gone (LESE-229)", () => {
		const JUNK = "zebra yak xenops";
		const junk = (bookId: string, overrides: Partial<SyncBook> = {}) =>
			book({
				bookId,
				content: JUNK,
				fileSize: JUNK.length,
				wordCount: 3,
				updatedAt: Date.now() + 60_000,
				...overrides,
			});
		const clearCloudData = (as: string) => db.transaction((tx) => purgeCloudData(tx, as));
		const holderAnchors = (bookId: string, word: number) => ({
			highlights: [
				{
					highlightId: "held-h1",
					bookId,
					startWord: word,
					startCharInWord: 0,
					endWord: word,
					endCharInWord: 1,
					color: "yellow" as const,
					note: null,
					deleted: false,
					createdAt: 1,
					updatedAt: Date.now() + 60_000,
				},
			],
			readingSessions: [
				{
					sessionId: "held-s1",
					bookId,
					mode: "scroll" as const,
					startedAt: 1_000,
					endedAt: 61_000,
					durationMs: 60_000,
					wordsRead: word,
					startWord: 0,
					endWord: word,
					wpmAvg: 200,
					updatedAt: 61_000,
				},
			],
		});

		for (const [client, headers] of [
			["3.0", APP],
			["2.2", RELEASED],
		] as const) {
			test(`after the holder's Clear cloud data, a ${client} holder's text is refused and the owner's revision admitted`, async () => {
				await push([book()]);
				const copy = await copyFor(friend);
				await clearCloudData(friend);

				await push([junk(copy.bookId)], friend, headers);
				expect(await row(friend, copy.bookId)).toMatchObject({
					originUserId: owner,
					originBookId: BOOK,
					content: null,
				});
				expect((await push([rev2()])).admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
			});

			test(`after the holder's Clear cloud data, a ${client} holder gets the owner's text back with its own position, highlight and sitting`, async () => {
				await push([book()]);
				const copy = await copyFor(friend);
				await clearCloudData(friend);

				await push(
					[junk(copy.bookId, { wordPosition: 2 })],
					friend,
					headers,
					holderAnchors(copy.bookId, 2),
				);
				const pulled = (await pull(friend, headers)).books.find((b) => b.bookId === copy.bookId);
				expect(pulled).toMatchObject({ content: REV1_TEXT, wordPosition: 2 });
				expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, wordCount: 5 });
				const [highlight] = await db
					.select()
					.from(syncHighlights)
					.where(eq(syncHighlights.userId, friend));
				const [sitting] = await db
					.select()
					.from(syncReadingSessions)
					.where(eq(syncReadingSessions.userId, friend));
				expect([highlight?.startWord, sitting?.endWord]).toEqual([2, 2]);
			});
		}

		test("a copy given back after the owner revised it has the holder's anchors carried onto the revision", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			await clearCloudData(friend);
			await push([rev2()]);

			// "three" is word 2 of the first text and word 3 of the second.
			await push(
				[junk(copy.bookId, { wordPosition: 2 })],
				friend,
				APP,
				holderAnchors(copy.bookId, 2),
			);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: null, contentRev: 1 });

			const pulled = (await pull(friend)).books.find((b) => b.bookId === copy.bookId);
			expect(pulled).toMatchObject({ content: REV2_TEXT, contentRev: 2, wordPosition: 3 });
			const [highlight] = await db
				.select()
				.from(syncHighlights)
				.where(eq(syncHighlights.userId, friend));
			const [sitting] = await db
				.select()
				.from(syncReadingSessions)
				.where(eq(syncReadingSessions.userId, friend));
			expect([highlight?.startWord, sitting?.endWord]).toEqual([3, 3]);
		});

		test("a 2.2 holder is not given a text the owner revised, nor asked for its own again", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			await clearCloudData(friend);
			await push([rev2()]);
			await push([junk(copy.bookId)], friend, RELEASED);

			const pulled = await pull(friend, RELEASED);
			expect(pulled.books.find((b) => b.bookId === copy.bookId)?.content ?? null).toBeNull();
			expect(pulled.contentBookIds).toContain(copy.bookId);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: null, contentRev: 1 });
		});

		test("after the owner's Clear cloud data, the copy keeps its text and the owner's book shares again", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			await clearCloudData(owner);

			await push([junk(copy.bookId)], friend);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT });

			await push([book({ updatedAt: 1_500 })]);
			expect((await push([rev2()])).admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
			const pulled = (await pull(friend)).books.find((b) => b.bookId === copy.bookId);
			expect(pulled).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});

		test("after the tombstone purge, the holder's push of the book is the copy again and stops no revision", async () => {
			await push([book()]);
			const copy = await copyFor(friend);
			await push(
				[book({ bookId: copy.bookId, deleted: true, updatedAt: Date.now() + 1_000 })],
				friend,
			);
			await db.transaction((tx) => purgeBookTombstones(tx, friend));

			await push([junk(copy.bookId)], friend);
			expect(await row(friend, copy.bookId)).toMatchObject({ originUserId: owner, content: null });
			expect((await push([rev2()])).admittedRevisions).toEqual([{ bookId: BOOK, contentRev: 2 }]);
			const pulled = (await pull(friend)).books.find((b) => b.bookId === copy.bookId);
			expect(pulled).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});
	});

	test("a pull marks a shared copy, never the owner's own book", async () => {
		await push([book()]);
		const copy = await copyFor(friend);
		expect((await pull(friend)).books.find((b) => b.bookId === copy.bookId)?.isCopy).toBe(true);
		expect((await pull()).books.find((b) => b.bookId === BOOK)?.isCopy).toBeUndefined();
	});
});
