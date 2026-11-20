// @vitest-environment node
//
// A revised book pushed again after its revisions are gone (Clear cloud data, a
// tombstone purge), against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type {
	BookRevisionMap,
	SyncBook,
	SyncBookmark,
	SyncHighlight,
	SyncPayload,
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
	syncHighlights,
} from "~/db/schema";
import { purgeCloudData } from "~/lib/account-deletion";
import { nativeRevisionContentHash, revisionMapsBetween } from "~/lib/book-revisions";
import { copyBookForUser } from "~/lib/social/copy-book";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "book-revisions" };
const BOOK = "bab0b0be";
const REV1_TEXT = "alpha beta gamma delta epsilon";
const REV2_TEXT = "alpha beta inserted gamma delta epsilon";
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 3 },
	],
};
const REV3_TEXT = "alpha beta inserted gamma delta epsilon zeta";
const REV3_MAP: BookRevisionMap = { fromRev: 2, runs: [{ from: 0, to: 0, length: 6 }] };
const REV4_TEXT = "beta inserted gamma delta epsilon zeta";
const REV4_MAP: BookRevisionMap = { fromRev: 3, runs: [{ from: 1, to: 0, length: 6 }] };

describe.skipIf(!hasDb)("revision baseline after a cloud clear (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-base-a-${run}`;
	const friend = `test-base-b-${run}`;
	const all = [owner, friend];
	const origin = { originUserId: owner, originBookId: BOOK };

	async function wipe() {
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncBookmarks).where(inArray(syncBookmarks.userId, all));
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
		extra: Partial<SyncPayload> = {},
		as = owner,
	): Promise<{ unplacedAnchorBookIds?: string[] }> {
		const payload: SyncPayload = {
			books,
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
				headers: { "Content-Type": "application/json", ...REVS },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		if (!res.ok) throw new Error(`push ${res.status}: ${await res.text()}`);
		return res.status === 204 ? {} : ((await res.json()) as { unplacedAnchorBookIds?: string[] });
	}

	async function pull(headers: Record<string, string> = {}, as = owner): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers: { ...REVS, ...headers } }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	function book(overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "Baseline",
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

	const atRev = (rev: 2 | 3 | 4, overrides: Partial<SyncBook> = {}) => {
		const text = { 2: REV2_TEXT, 3: REV3_TEXT, 4: REV4_TEXT }[rev];
		const map = { 2: REV2_MAP, 3: REV3_MAP, 4: REV4_MAP }[rev];
		return book({
			content: text,
			fileSize: text.length,
			wordCount: text.split(" ").length,
			contentRev: rev,
			revisionMap: map,
			updatedAt: 1_000 * rev,
			...overrides,
		});
	};

	const hashOf = (text: string) => nativeRevisionContentHash(text, 1);

	/** The owner's book revised to 3, then Clear cloud data. */
	async function revisedThenCleared() {
		await push([book()]);
		await push([atRev(2)]);
		await push([atRev(3)]);
		await db.transaction((tx) => purgeCloudData(tx, owner));
	}

	async function stored(as = owner, bookId = BOOK) {
		const [row] = await db
			.select({
				content: syncBooks.content,
				contentRev: syncBooks.contentRev,
				textRev: syncBooks.textRev,
				wordPosition: syncBooks.wordPosition,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return row;
	}

	const highlight: SyncHighlight = {
		highlightId: "h-base",
		bookId: BOOK,
		startWord: 2,
		startCharInWord: 0,
		endWord: 3,
		endCharInWord: 5,
		color: "yellow",
		note: null,
		text: "inserted gamma",
		deleted: false,
		createdAt: 3_000,
		updatedAt: 3_000,
	};
	const bookmark: SyncBookmark = {
		bookmarkId: "b-base",
		bookId: BOOK,
		word: 6,
		label: null,
		deleted: false,
		createdAt: 3_000,
		updatedAt: 3_000,
	};

	test("a device re-pushing its revision after the clear lays it down with its anchors", async () => {
		await revisedThenCleared();
		const result = await push([atRev(3, { revisionMap: undefined, wordPosition: 4 })], {
			highlights: [highlight],
			bookmarks: [bookmark],
		});
		expect(result.unplacedAnchorBookIds ?? []).toEqual([]);
		expect(await stored()).toMatchObject({
			content: REV3_TEXT,
			contentRev: 3,
			textRev: 3,
			wordPosition: 4,
		});
		const rows = await db
			.select()
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, owner));
		expect(rows).toMatchObject([{ rev: 3, fromRev: 3, runs: [], contentHash: hashOf(REV3_TEXT) }]);

		// Another device holding the same text pulls the anchors on their words.
		const same = await pull({
			"X-Sync-Have": BOOK,
			"X-Sync-Have-Revs": `${BOOK}@3:${hashOf(REV3_TEXT).slice(0, 8)}`,
		});
		expect(same.books[0]).toMatchObject({ contentRev: 3, wordPosition: 4 });
		expect(same.books[0]?.content).toBeUndefined();
		expect(same.highlights).toMatchObject([{ highlightId: "h-base", startWord: 2, endWord: 3 }]);
		expect(same.bookmarks).toMatchObject([{ bookmarkId: "b-base", word: 6 }]);

		// A new device gets the text.
		const fresh = await pull();
		expect(fresh.books[0]).toMatchObject({ contentRev: 3, content: REV3_TEXT });
	});

	test("a device behind the baseline gets its text with no map to apply", async () => {
		await revisedThenCleared();
		await push([atRev(3, { revisionMap: undefined })]);

		// Still on the first revision: no hash to name, and no map leads past the baseline.
		const first = await pull({ "X-Sync-Have": BOOK });
		expect(first.books[0]).toMatchObject({ contentRev: 3, content: REV3_TEXT });
		expect(first.books[0]?.revisionMaps).toBeUndefined();

		// On a revision whose record went with the clear.
		const second = await pull({
			"X-Sync-Have": BOOK,
			"X-Sync-Have-Revs": `${BOOK}@2:${hashOf(REV2_TEXT).slice(0, 8)}`,
		});
		expect(second.books[0]).toMatchObject({ contentRev: 3, content: REV3_TEXT });
		expect(second.books[0]?.revisionMaps).toBeUndefined();
	});

	test("its anchors counted in an older text are not placed on the baseline", async () => {
		await revisedThenCleared();
		await push([atRev(3, { revisionMap: undefined })]);
		const result = await push([book({ content: undefined, wordPosition: 3, updatedAt: 9_000 })], {
			highlights: [{ ...highlight, highlightId: "h-old", startWord: 0, endWord: 0 }],
		});
		expect(result.unplacedAnchorBookIds).toEqual([BOOK]);
		expect(await stored()).toMatchObject({ contentRev: 3, wordPosition: 0 });
		const live = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(eq(syncHighlights.userId, owner));
		expect(live).toEqual([]);
	});

	test("a map never leads across a baseline", async () => {
		await push([book()]);
		await push([atRev(2)]);
		await db.transaction((tx) => purgeCloudData(tx, owner));
		// A baseline right after the first revision would pass a count of rows alone.
		await push([atRev(2, { revisionMap: undefined })]);
		expect(await revisionMapsBetween(db, origin, 1, 2)).toBeNull();
		const first = await pull({ "X-Sync-Have": BOOK });
		expect(first.books[0]?.revisionMaps).toBeUndefined();
	});

	test("anchors counted in the revision before a baseline are not placed on it", async () => {
		await push([book()]);
		await push([atRev(2)]);
		await db.transaction((tx) => purgeCloudData(tx, owner));
		await push([atRev(2, { revisionMap: undefined })]);
		const result = await push([book({ content: undefined, wordPosition: 3, updatedAt: 9_000 })], {
			highlights: [{ ...highlight, highlightId: "h-before", startWord: 0, endWord: 0 }],
		});
		expect(result.unplacedAnchorBookIds).toEqual([BOOK]);
		const live = await db
			.select({ id: syncHighlights.highlightId })
			.from(syncHighlights)
			.where(eq(syncHighlights.userId, owner));
		expect(live).toEqual([]);
	});

	test("the owner revises on from the baseline as from any recorded revision", async () => {
		await revisedThenCleared();
		await push([atRev(3, { revisionMap: undefined })]);
		await push([atRev(4)]);
		expect(await stored()).toMatchObject({ content: REV4_TEXT, contentRev: 4 });
		expect(await revisionMapsBetween(db, origin, 3, 4)).toEqual([REV4_MAP.runs]);
		expect(await revisionMapsBetween(db, origin, 2, 4)).toBeNull();
	});

	test("a recorded revision keeps its text: compare-and-set still holds with rows left", async () => {
		await push([book()]);
		await push([atRev(2)]);
		await push([atRev(3)]);
		// The friend's copy keeps the origin's revisions alive through the owner's clear.
		await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await db.transaction((tx) => purgeCloudData(tx, owner));

		const other = "something else entirely and longer than before";
		await push([
			atRev(3, { content: other, fileSize: other.length, wordCount: 7, revisionMap: undefined }),
		]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
		await push([
			atRev(4, { content: other, fileSize: other.length, wordCount: 7, revisionMap: undefined }),
		]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
		const revs = await db
			.select({ rev: syncBookRevisions.rev })
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, owner))
			.orderBy(syncBookRevisions.rev);
		expect(revs).toEqual([{ rev: 2 }, { rev: 3 }]);
	});

	test("a shared book is never laid down again past its copies' text", async () => {
		await push([book()]);
		await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await db.transaction((tx) => purgeCloudData(tx, owner));
		// No revision was ever recorded, yet the friend's copy still reads the first one.
		const other = "a different book that shares nothing with it";
		await push([
			atRev(3, { content: other, fileSize: other.length, wordCount: 8, revisionMap: undefined }),
		]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
		const revs = await db
			.select()
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, owner));
		expect(revs).toEqual([]);
	});

	test("after a cloud clear a shared book's revision is measured against the copy's text", async () => {
		await push([book()]);
		await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId: BOOK,
				recipientId: friend,
				via: "share",
			}),
		);
		await db.transaction((tx) => purgeCloudData(tx, owner));
		const other = "a different book that shares nothing with it";
		await push([
			atRev(2, {
				content: other,
				fileSize: other.length,
				wordCount: 8,
				revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 1 }] },
			}),
		]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });

		await push([atRev(2)]);
		expect(await stored()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
	});

	test("a stored row is never jumped past by a baseline", async () => {
		await revisedThenCleared();
		// Another device of the account, still on the first revision, pushed first.
		await push([book({ updatedAt: 5_000 })]);
		await push([atRev(3, { revisionMap: undefined, updatedAt: 6_000 })]);
		expect(await stored()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
	});

	test("a copy never lays down a baseline of its origin", async () => {
		await push([book()], {}, friend);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: friend,
				sourceBookId: BOOK,
				recipientId: owner,
				via: "share",
			}),
		);
		await db.transaction((tx) => purgeCloudData(tx, owner));
		// The copy record outlives the clear, so the re-pushed book still reads the friend's origin.
		await push([atRev(3, { bookId: copy.bookId, revisionMap: undefined })]);
		expect(await stored(owner, copy.bookId)).toMatchObject({ content: null, contentRev: 1 });
	});

	test("a baseline needs a word count its text can hold", async () => {
		await revisedThenCleared();
		await push([atRev(3, { revisionMap: undefined, wordCount: 10_000 })]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
		await push([atRev(3, { revisionMap: undefined, wordCount: null })]);
		expect(await stored()).toMatchObject({ content: null, contentRev: 1 });
	});
});
