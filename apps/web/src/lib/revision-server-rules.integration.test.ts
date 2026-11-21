// @vitest-environment node
//
// The server's revision rules for pulls that name their text (LESE-222.5) and
// for link ranges, revision cleanup, unreadable copies and wholesale
// replacement (LESE-222.4). Skipped when DATABASE_URL is unset; point it at a
// throwaway database.
import { randomUUID } from "node:crypto";
import {
	type BookRevisionMap,
	HAVE_REV_HASH_CHARS,
	type SyncBook,
	type SyncPayload,
	type SyncResponse,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBookCopy, syncBookRevisions, syncBooks } from "~/db/schema";
import { deleteUserAccount, purgeCloudData } from "~/lib/account-deletion";
import { nativeRevisionContentHash } from "~/lib/book-revisions";
import { contentUsage } from "~/lib/content-quota";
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

const REVS = { "X-Sync-Capabilities": "book-revisions" };
const BOOK = "eeee0005";
const REV1_TEXT = "one two three four five";
const REV2_TEXT = "one two inserted three five six";
const REV3_TEXT = "one two inserted three five six seven";
// "four" was dropped, "inserted" and "six" added.
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 1 },
		{ from: 4, to: 4, length: 1 },
	],
};
const REV3_MAP: BookRevisionMap = { fromRev: 2, runs: [{ from: 0, to: 0, length: 6 }] };
const REV2_HASH = nativeRevisionContentHash(REV2_TEXT, 1);
const FOREIGN = "deadbeef";

describe.skipIf(!hasDb)("revision server rules (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-rules-a-${run}`;
	const friend = `test-rules-b-${run}`;
	const leaving = `test-rules-c-${run}`;
	const all = [owner, friend, leaving];

	async function wipe() {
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

	async function push(books: SyncBook[], headers: Record<string, string> = REVS, as = owner) {
		const payload: SyncPayload = {
			books,
			settings: null,
			highlights: [],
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
	}

	async function pull(headers: Record<string, string>, as = owner): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}

	const book = (overrides: Partial<SyncBook> = {}): SyncBook => ({
		bookId: BOOK,
		title: "Rules",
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

	const rev3 = () =>
		book({
			content: REV3_TEXT,
			fileSize: REV3_TEXT.length,
			wordCount: 7,
			contentRev: 3,
			revisionMap: REV3_MAP,
			updatedAt: 3_000,
		});

	async function row(as = owner, bookId = BOOK) {
		const [found] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return found;
	}

	const revisionRows = (originUserId = owner) =>
		db
			.select({ rev: syncBookRevisions.rev })
			.from(syncBookRevisions)
			.where(eq(syncBookRevisions.originUserId, originUserId));

	const copyFor = (recipientId: string, capabilities?: ReadonlySet<string>, sourceBookId = BOOK) =>
		db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId,
				recipientId,
				via: "share",
				capabilities,
			}),
		);

	describe("a pull that names the text it holds", () => {
		const have = (revs: string) => ({ ...REVS, "X-Sync-Have": BOOK, "X-Sync-Have-Revs": revs });

		test("at the stored revision with its hash, or without one, gets neither text nor maps", async () => {
			await push([book()]);
			await push([rev2()]);
			for (const revs of [`${BOOK}@2:${REV2_HASH.slice(0, HAVE_REV_HASH_CHARS)}`, `${BOOK}@2`]) {
				const [pulled] = (await pull(have(revs))).books;
				expect(pulled?.content).toBeUndefined();
				expect(pulled?.revisionMaps).toBeUndefined();
			}
		});

		test("at the stored revision with another text's hash gets the stored text, without maps", async () => {
			await push([book()]);
			await push([rev2()]);
			const [pulled] = (await pull(have(`${BOOK}@2:${FOREIGN}`))).books;
			expect(pulled).toMatchObject({ contentRev: 2, content: REV2_TEXT });
			expect(pulled?.revisionMaps).toBeUndefined();
		});

		test("at the first revision with another text's hash gets the stored text", async () => {
			await push([book()]);
			const [foreign] = (await pull(have(`${BOOK}@1:${FOREIGN}`))).books;
			expect(foreign).toMatchObject({ contentRev: 1, content: REV1_TEXT });
		});

		test("at an older revision gets maps from it only when its hash matches", async () => {
			await push([book()]);
			await push([rev2()]);
			await push([rev3()]);
			const named = (await pull(have(`${BOOK}@2:${REV2_HASH.slice(0, HAVE_REV_HASH_CHARS)}`)))
				.books[0];
			expect(named).toMatchObject({ contentRev: 3, content: REV3_TEXT });
			expect(named?.revisionMaps?.map((m) => m.fromRev)).toEqual([2]);

			const foreign = (await pull(have(`${BOOK}@2:${FOREIGN}`))).books[0];
			expect(foreign).toMatchObject({ contentRev: 3, content: REV3_TEXT });
			expect(foreign?.revisionMaps).toBeUndefined();
		});

		test("answers a hashless entry next to a hashed one each by its own", async () => {
			const other = "eeee0006";
			await push([book(), book({ bookId: other })]);
			await push([rev2(), rev2({ bookId: other })]);
			const { books } = await pull({
				...REVS,
				"X-Sync-Have": `${BOOK},${other}`,
				"X-Sync-Have-Revs": `${BOOK}@2,${other}@2:${FOREIGN}`,
			});
			expect(books.find((b) => b.bookId === BOOK)?.content).toBeUndefined();
			expect(books.find((b) => b.bookId === other)).toMatchObject({ content: REV2_TEXT });
		});

		test("past the stored revision is the client's own, not yet pushed, and gets no text", async () => {
			await push([book()]);
			await push([rev2()]);
			const [pulled] = (await pull(have(`${BOOK}@3:${FOREIGN}`))).books;
			expect(pulled?.content).toBeUndefined();
			expect(pulled?.revisionMaps).toBeUndefined();
		});

		test("of a row that stores no text is sent nothing in its place", async () => {
			await push([book()]);
			await push([rev2()]);
			await db
				.update(syncBooks)
				.set({ content: null })
				.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, BOOK)));
			const [pulled] = (await pull(have(`${BOOK}@2:${FOREIGN}`))).books;
			expect(pulled).toMatchObject({ contentRev: 2 });
			expect(pulled).not.toHaveProperty("content");
		});

		test("of a serial chapter is answered by the chapter's own sync, not by its hash", async () => {
			await push([book()]);
			await push([rev2()]);
			await db
				.update(syncBooks)
				.set({ seriesId: "serial" })
				.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, BOOK)));
			const [pulled] = (await pull(have(`${BOOK}@2:${FOREIGN}`))).books;
			expect(pulled?.content).toBeUndefined();
		});

		test("from a 2.2 client, without capabilities or revisions, is answered as before", async () => {
			await push([book()], {});
			const held = (await pull({ "X-Sync-Have": BOOK })).books[0];
			expect(held).toMatchObject({ contentRev: 1 });
			expect(held?.content).toBeUndefined();
			expect((await pull({})).books[0]).toMatchObject({ content: REV1_TEXT, contentRev: 1 });

			await push([rev2()]);
			expect((await pull({ "X-Sync-Have": BOOK })).books).toEqual([]);
		});
	});

	describe("a content-less entry at the stored revision", () => {
		const described = (overrides: Partial<SyncBook>) =>
			rev2({
				content: undefined,
				revisionMap: undefined,
				wordCount: 9,
				fileSize: 99,
				chapters: '[{"title":"One","startWord":0}]',
				updatedAt: 3_000,
				...overrides,
			});

		test("updates what describes the text only with that text's hash", async () => {
			await push([book()]);
			await push([rev2()]);

			await push([described({})]);
			await push([described({ contentHash: nativeRevisionContentHash(REV1_TEXT, 1) })]);
			expect(await row()).toMatchObject({ wordCount: 6, chapters: null, contentRev: 2 });

			await push([described({ contentHash: REV2_HASH })]);
			expect(await row()).toMatchObject({
				wordCount: 9,
				fileSize: 99,
				chapters: '[{"title":"One","startWord":0}]',
				contentRev: 2,
				textRev: 2,
				content: REV2_TEXT,
			});
		});
	});

	describe("link ranges", () => {
		// "three" (word 2) is word 3 of revision 2; "four" (word 3) is gone.
		const LINKS = JSON.stringify([
			{ href: "https://three.test", startWord: 2, endWord: 2 },
			{ href: "https://four.test", startWord: 3, endWord: 3 },
		]);
		const RAISED = JSON.stringify([{ href: "https://three.test", startWord: 3, endWord: 3 }]);

		test("are stored with content and carried into a raised revision, for the owner and its copies", async () => {
			await push([book({ linkRanges: LINKS })]);
			expect((await row())?.linkRanges).toBe(LINKS);
			const copy = await copyFor(friend);

			await push([rev2()]);
			expect((await row())?.linkRanges).toBe(RAISED);

			await pull({ ...REVS, "X-Sync-Have": copy.bookId }, friend);
			expect(await row(friend, copy.bookId)).toMatchObject({ contentRev: 2, linkRanges: RAISED });
		});

		test("keep only web links, and land only with the text they count words in", async () => {
			await push([
				book({
					linkRanges: JSON.stringify([
						{ href: "javascript:alert(1)", startWord: 0, endWord: 0 },
						{ href: "https://three.test", startWord: 2, endWord: 2, extra: "x" },
						{ href: "https://backwards.test", startWord: 3, endWord: 1 },
					]),
				}),
			]);
			const kept = JSON.stringify([{ href: "https://three.test", startWord: 2, endWord: 2 }]);
			expect((await row())?.linkRanges).toBe(kept);

			await push([book({ content: undefined, linkRanges: LINKS, updatedAt: 2_000 })]);
			expect((await row())?.linkRanges).toBe(kept);
		});

		test("pushed with a raise's content are taken as they are", async () => {
			await push([book({ linkRanges: LINKS })]);
			await push([rev2({ linkRanges: RAISED })]);
			expect((await row())?.linkRanges).toBe(RAISED);
		});
	});

	describe("revision rows", () => {
		test("go with Clear cloud data once no copy reads them, and stop counting against quota", async () => {
			await push([book()]);
			const beforeRaise = await contentUsage(db, owner);
			await push([rev2()]);
			const copy = await copyFor(friend);

			await db.transaction((tx) => purgeCloudData(tx, owner));
			expect(await revisionRows()).toEqual([{ rev: 2 }]);

			await db.transaction((tx) => purgeCloudData(tx, friend));
			expect(await revisionRows()).toEqual([]);
			expect(await contentUsage(db, owner)).toBe(0);
			expect(beforeRaise).toBeGreaterThan(0);
			expect(await row(friend, copy.bookId)).toBeUndefined();
		});

		test("go with the tombstone purge of their last book", async () => {
			await push([book()]);
			await push([rev2()]);
			await push([rev2({ content: undefined, revisionMap: undefined, deleted: true })]);
			expect(await revisionRows()).toEqual([{ rev: 2 }]);

			await db.transaction((tx) => purgeBookTombstones(tx, owner));
			expect(await revisionRows()).toEqual([]);
		});

		test("go with the purge of every user's tombstones, and stay for a book still read", async () => {
			await push([book()]);
			await push([rev2()]);
			await push([rev2({ content: undefined, revisionMap: undefined, deleted: true })]);
			await push([book()], REVS, leaving);
			await push([rev2()], REVS, leaving);

			const rolledBack = new Error("roll back the global purge");
			const rowsAfter = db.transaction(async (tx) => {
				await purgeBookTombstones(tx);
				const revs = (originUserId: string) =>
					tx
						.select({ rev: syncBookRevisions.rev })
						.from(syncBookRevisions)
						.where(eq(syncBookRevisions.originUserId, originUserId));
				// Other test files share the database: look inside, then undo.
				expect(await revs(owner)).toEqual([]);
				expect(await revs(leaving)).toEqual([{ rev: 2 }]);
				throw rolledBack;
			});
			await expect(rowsAfter).rejects.toBe(rolledBack);
		});

		test("go with the account", async () => {
			await push([book()], REVS, leaving);
			await push([rev2()], REVS, leaving);
			expect(await revisionRows(leaving)).toEqual([{ rev: 2 }]);

			await deleteUserAccount(leaving);
			expect(await revisionRows(leaving)).toEqual([]);
			await db
				.insert(user)
				.values({ id: leaving, name: `Name ${leaving}`, email: `${leaving}@example.test` });
		});
	});

	describe("a copy for a client that cannot read the book", () => {
		test("is refused with no row and no quota, and made for one that can", async () => {
			await push([book()]);
			await push([rev2()]);

			await expect(copyFor(friend, new Set())).rejects.toMatchObject({ code: "update_required" });
			expect(await db.select().from(syncBooks).where(eq(syncBooks.userId, friend))).toEqual([]);
			expect(await contentUsage(db, friend)).toBe(0);

			const copy = await copyFor(friend, new Set(["book-revisions"]));
			expect(await row(friend, copy.bookId)).toMatchObject({ contentRev: 2, content: REV2_TEXT });
		});

		test("of an identity revision is made for every client", async () => {
			await push([book()]);
			await push([
				book({
					contentRev: 2,
					revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 5 }] },
					updatedAt: 2_000,
				}),
			]);
			expect(await row()).toMatchObject({ contentRev: 2, textRev: 1 });
			const copy = await copyFor(friend, new Set());
			expect(await row(friend, copy.bookId)).toMatchObject({ contentRev: 2, textRev: 1 });
		});
	});

	describe("a revision of a shared book", () => {
		// Keeps "one two" of five words: under half of the shorter text.
		const WHOLESALE = "one two quite another book entirely";
		const wholesale = (overrides: Partial<SyncBook> = {}) =>
			rev2({
				content: WHOLESALE,
				fileSize: WHOLESALE.length,
				wordCount: 7,
				revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] },
				...overrides,
			});

		test("that keeps too few of its words is refused, and the copies keep their text", async () => {
			const links = JSON.stringify([{ href: "https://two.test", startWord: 1, endWord: 1 }]);
			await push([book({ linkRanges: links })]);
			const copy = await copyFor(friend);
			await push([
				wholesale({
					linkRanges: JSON.stringify([{ href: "https://other.test", startWord: 5, endWord: 6 }]),
				}),
			]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1, linkRanges: links });
			expect(await revisionRows()).toEqual([]);

			await pull({ ...REVS, "X-Sync-Have": copy.bookId }, friend);
			expect(await row(friend, copy.bookId)).toMatchObject({ content: REV1_TEXT, contentRev: 1 });

			await push([rev2()]);
			expect(await row()).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});

		test("is judged by the words both texts hold, not by the runs the map claims", async () => {
			await push([book()]);
			await copyFor(friend);
			await push([
				wholesale({ revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 5 }] } }),
			]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("is measured against the stored text, so a shrinking revision cannot walk it away", async () => {
			await push([book()]);
			await copyFor(friend);
			await push([
				rev2({
					content: "one two",
					fileSize: 7,
					wordCount: 2,
					revisionMap: { fromRev: 1, runs: [{ from: 0, to: 0, length: 2 }] },
				}),
			]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("counts no word where a run reaches past both texts", async () => {
			const padded = `x${" ".repeat(60)}`;
			await push([book({ wordCount: 50 })]);
			await copyFor(friend);
			await push([
				rev2({
					content: padded,
					fileSize: padded.length,
					wordCount: 60,
					revisionMap: { fromRev: 1, runs: [{ from: 10, to: 10, length: 40 }] },
				}),
			]);
			expect(await row()).toMatchObject({ content: REV1_TEXT, contentRev: 1 });
		});

		test("is checked for a few books per push, and the rest land on a later push", async () => {
			const ids = ["eeee0101", "eeee0102", "eeee0103", "eeee0104"];
			await push(ids.map((bookId) => book({ bookId })));
			for (const bookId of ids) await copyFor(friend, undefined, bookId);
			await push(ids.map((bookId) => rev2({ bookId })));
			const revs = await Promise.all(
				ids.map(async (bookId) => (await row(owner, bookId))?.contentRev),
			);
			expect(revs).toEqual([2, 2, 2, 1]);

			await push([rev2({ bookId: ids[3] })]);
			expect(await row(owner, ids[3])).toMatchObject({ content: REV2_TEXT, contentRev: 2 });
		});

		// "four" stays in place against revision 1's text, but not against revision 2's.
		const AGAINST_REV1 = "one two three four fivex x y";
		const fromRev2 = () =>
			book({
				content: AGAINST_REV1,
				fileSize: AGAINST_REV1.length,
				wordCount: 7,
				contentRev: 3,
				revisionMap: { fromRev: 2, runs: [{ from: 0, to: 0, length: 6 }] },
				updatedAt: 3_000,
			});

		test("after the owner cleared the cloud is refused without a copy of the revision it maps from", async () => {
			await push([book()]);
			await copyFor(friend);
			await push([rev2()]);
			await db.transaction((tx) => purgeCloudData(tx, owner));

			await push([fromRev2()]);
			expect((await row())?.content ?? null).toBeNull();
			expect(await revisionRows()).toEqual([{ rev: 2 }]);
		});

		test("after the owner cleared the cloud is measured against a copy of the revision it maps from", async () => {
			await push([book()]);
			await copyFor(friend);
			await push([rev2()]);
			await copyFor(leaving);
			await db.transaction((tx) => purgeCloudData(tx, owner));

			await push([rev3()]);
			expect(await row()).toMatchObject({ content: REV3_TEXT, contentRev: 3 });
		});

		test("is not held to the floor while the book has no copy", async () => {
			await push([book()]);
			await push([wholesale()]);
			expect(await row()).toMatchObject({ content: WHOLESALE, contentRev: 2 });
		});
	});
});
