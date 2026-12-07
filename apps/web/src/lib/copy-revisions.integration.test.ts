// @vitest-environment node
//
// A new revision reaching the devices that hold the book (LESE-72.12) and the
// copies friends hold of it (LESE-72.10). Skipped when DATABASE_URL is unset;
// point it at a throwaway database.
import { randomUUID } from "node:crypto";
import {
	type EqualRun,
	type SyncBook,
	type SyncPayload,
	type SyncResponse,
	WordIndex,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	socialBlock,
	socialRestriction,
	socialTakedown,
	syncBookCopy,
	syncBookRevisions,
	syncBooks,
	syncHighlights,
} from "~/db/schema";
import { copyBookForUser } from "~/lib/social/copy-book";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const CAPABLE = { "X-Sync-Capabilities": "book-revisions" };

const REV1 = "One two three four five six seven eight nine ten.";
// "four" is gone, "new words" came in before "eight".
const REV2 = "One two three five six seven new words eight nine ten.";
const RUNS: EqualRun[] = [
	{ from: 0, to: 0, length: 3 },
	{ from: 4, to: 3, length: 3 },
	{ from: 7, to: 8, length: 3 },
];

describe.skipIf(!hasDb)("revisions reaching devices and copies (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-copyrev-o-${run}`;
	const friend = `test-copyrev-f-${run}`;
	const blocked = `test-copyrev-b-${run}`;
	const gated = `test-copyrev-g-${run}`;
	const all = [owner, friend, blocked, gated];
	const BOOK = randomUUID().replace(/-/g, "").slice(0, 8);
	let friendBook = "";
	let blockedBook = "";
	let gatedBook = "";

	function book(content: string, overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "Counting",
			author: null,
			fileSize: content.length,
			wordCount: WordIndex.build(content).wordCount,
			wordPosition: 0,
			content,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	async function push(as: string, body: Partial<SyncPayload>, headers = CAPABLE) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...body,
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

	async function pull(as: string, headers: Record<string, string>): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return res.json();
	}

	async function row(userId: string, bookId: string) {
		const [r] = await db
			.select({
				contentRev: syncBooks.contentRev,
				content: syncBooks.content,
				wordPosition: syncBooks.wordPosition,
				wordCount: syncBooks.wordCount,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		return r;
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		await push(owner, { books: [book(REV1)] });
		const copyFor = async (recipientId: string) =>
			(
				await db.transaction((tx) =>
					copyBookForUser(tx, {
						sourceUserId: owner,
						sourceBookId: BOOK,
						recipientId,
						via: "share",
					}),
				)
			).bookId;
		friendBook = await copyFor(friend);
		blockedBook = await copyFor(blocked);
		gatedBook = await copyFor(gated);
		await db.insert(socialBlock).values({ blockerId: blocked, blockedId: owner });
		// The friend reads at "six" and marks "four five" on revision 1.
		await push(friend, {
			books: [
				book(REV1, {
					bookId: friendBook,
					content: undefined,
					wordPosition: 5,
					updatedAt: Date.now() + 60_000,
				}),
			],
			highlights: [
				{
					highlightId: `h-${run}`,
					bookId: friendBook,
					startWord: 3,
					startCharInWord: 1,
					endWord: 4,
					endCharInWord: 2,
					color: "yellow",
					note: null,
					text: "our fi",
					deleted: false,
					createdAt: 2_000,
					updatedAt: 2_000,
				},
			],
		});
		await push(owner, {
			books: [
				book(REV2, { contentRev: 2, revisionMap: { fromRev: 1, runs: RUNS }, updatedAt: 500 }),
			],
		});
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db.delete(socialTakedown).where(inArray(socialTakedown.userId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
		await db.delete(user).where(inArray(user.id, all));
	});

	test("the owner's other device holding revision 1 gets revision 2 and the map there", async () => {
		const data = await pull(owner, { ...CAPABLE, "X-Sync-Have": BOOK });
		const b = data.books.find((x) => x.bookId === BOOK);
		expect(b).toMatchObject({ contentRev: 2, content: REV2 });
		expect(b?.revisionMaps).toEqual([{ fromRev: 1, runs: RUNS }]);
	});

	test("a device that states it holds revision 2 gets no text again", async () => {
		const data = await pull(owner, {
			...CAPABLE,
			"X-Sync-Have": BOOK,
			"X-Sync-Have-Revs": `${BOOK}@2`,
		});
		const b = data.books.find((x) => x.bookId === BOOK);
		expect(b?.content).toBeUndefined();
		expect(b?.revisionMaps).toBeUndefined();
	});

	test("a client without revisions never raises the friend's copy", async () => {
		const data = await pull(friend, { "X-Sync-Have": friendBook });
		expect(data.books.find((x) => x.bookId === friendBook)).toMatchObject({ contentRev: 1 });
		expect(await row(friend, friendBook)).toMatchObject({ contentRev: 1, content: REV1 });
	});

	test("the friend's next sync carries the copy to revision 2 with its anchors on the same words", async () => {
		const data = await pull(friend, { ...CAPABLE, "X-Sync-Have": friendBook });
		const b = data.books.find((x) => x.bookId === friendBook);
		expect(b).toMatchObject({ contentRev: 2, content: REV2, wordPosition: 4 });
		expect(b?.revisionMaps).toEqual([{ fromRev: 1, runs: RUNS }]);
		expect(await row(friend, friendBook)).toMatchObject({
			contentRev: 2,
			content: REV2,
			wordCount: WordIndex.build(REV2).wordCount,
		});
		// "four" is gone: the start moves on to "five", the end stays on "five".
		expect(data.highlights.find((h) => h.highlightId === `h-${run}`)).toMatchObject({
			startWord: 3,
			startCharInWord: 0,
			endWord: 3,
			endCharInWord: 2,
		});
	});

	test("a client without revisions is withheld the raised copy, so its device keeps the old one", async () => {
		const data = await pull(friend, { "X-Sync-Have": friendBook });
		expect(data.books.find((x) => x.bookId === friendBook)).toBeUndefined();
		expect(data.highlights.find((h) => h.bookId === friendBook)).toBeUndefined();
	});

	test("a copy whose holder blocked the owner stays at its revision", async () => {
		await pull(blocked, { ...CAPABLE, "X-Sync-Have": blockedBook });
		expect(await row(blocked, blockedBook)).toMatchObject({ contentRev: 1, content: REV1 });
	});

	test("a copy stays at its revision while the owner's book is taken down, the owner's sharing is suspended or the text does not fit", async () => {
		const stillBehind = async () => {
			await pull(gated, { ...CAPABLE, "X-Sync-Have": gatedBook });
			expect(await row(gated, gatedBook)).toMatchObject({ contentRev: 1, content: REV1 });
		};

		const [takedown] = await db
			.insert(socialTakedown)
			.values({
				scope: "origin",
				userId: owner,
				bookId: BOOK,
				originUserId: owner,
				originBookId: BOOK,
			})
			.returning({ id: socialTakedown.id });
		await stillBehind();
		await db.delete(socialTakedown).where(eq(socialTakedown.id, takedown.id));

		const [restriction] = await db
			.insert(socialRestriction)
			.values({ userId: owner, kind: "sharing_suspended", reason: "test", createdBy: "test" })
			.returning({ id: socialRestriction.id });
		await stillBehind();
		await db.delete(socialRestriction).where(eq(socialRestriction.id, restriction.id));

		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "1");
		await stillBehind();
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", "");

		await pull(gated, { ...CAPABLE, "X-Sync-Have": gatedBook });
		expect(await row(gated, gatedBook)).toMatchObject({ contentRev: 2, content: REV2 });
	});
});
