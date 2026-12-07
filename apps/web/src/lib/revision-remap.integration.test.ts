// @vitest-environment node
//
// The revision drill: anchors of every kind, from clients on either revision,
// land on the same words after a book is re-imported as a new revision.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { createHash, randomUUID } from "node:crypto";
import type {
	BookRevisionMap,
	SyncBook,
	SyncBookmark,
	SyncHighlight,
	SyncPayload,
	SyncPushStamps,
	SyncReadingGoal,
	SyncReadingSession,
	SyncResponse,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	buddyRead,
	buddyReadComment,
	buddyReadMember,
	socialHandle,
	socialNotification,
	syncBookCopy,
	syncBookmarks,
	syncBookRevisions,
	syncBooks,
	syncHighlights,
	syncReadingGoals,
	syncReadingSessions,
} from "~/db/schema";
import { anchorsAtRowRevisions } from "~/lib/revision-remap";
import { getDiscussion, postComment, shareHighlight } from "~/lib/social/buddy-read-discussion";
import { createBuddyRead, respondToBuddyReadInvite } from "~/lib/social/buddy-reads";
import { copyBookForUser } from "~/lib/social/copy-book";
import { createFriendship } from "~/lib/social/friends";
import { claimHandle } from "~/lib/social/handle";
import { listInbox } from "~/lib/social/inbox";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "book-revisions" };
const BOOK = "eeee0004";
//              0   1   2     3    4
const REV1_TEXT = "one two three four five";
//              0   1   2        3     4    5
const REV2_TEXT = "one two inserted three five six";
const REV2_MAP: BookRevisionMap = {
	fromRev: 1,
	runs: [
		{ from: 0, to: 0, length: 2 },
		{ from: 2, to: 3, length: 1 },
		{ from: 4, to: 4, length: 1 },
	],
};
/** What a client that holds a revision presents for it when it pushes without the text. */
const hashOf = (text: string) => createHash("sha256").update(`1\0${text}`).digest("hex");
const REV2_HASH = hashOf(REV2_TEXT);
const THREE = { rev1: 2, rev2: 3 };
const FIVE = { rev1: 4, rev2: 4 };
const FOUR_REV1 = 3;

class RolledBack<T> extends Error {
	constructor(readonly rows: T) {
		super("rolled back");
	}
}

describe.skipIf(!hasDb)("revision remap (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-remap-a-${run}`;
	const bob = `test-remap-b-${run}`;
	const all = [alice, bob];
	let bobBook = "";

	type Push = Partial<Omit<SyncPayload, "books">> & { books?: SyncBook[] };

	async function push(as: string, body: Push, headers: Record<string, string> = {}) {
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
		return res;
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

	function highlight(overrides: Partial<SyncHighlight>): SyncHighlight {
		return {
			highlightId: "h",
			bookId: BOOK,
			startWord: 0,
			startCharInWord: 0,
			endWord: 0,
			endCharInWord: 0,
			color: "yellow",
			note: null,
			text: "x",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
			...overrides,
		};
	}

	function session(overrides: Partial<SyncReadingSession>): SyncReadingSession {
		return {
			sessionId: "s",
			bookId: BOOK,
			mode: "scroll",
			startedAt: 1_000,
			endedAt: 2_000,
			durationMs: 1_000,
			wordsRead: 3,
			startWord: 0,
			endWord: 0,
			furthestWord: null,
			wpmAvg: 200,
			updatedAt: 1_000,
			...overrides,
		};
	}

	const goal: SyncReadingGoal = {
		goalId: "g",
		bookId: BOOK,
		mode: "pace",
		status: "active",
		startedAt: 1_000,
		startWord: THREE.rev1,
		planStartDate: "2026-11-01",
		planStartWord: FOUR_REV1,
		targetDate: "2026-12-01",
		dailyPercent: 1,
		carriedDaysMet: 0,
		completedAt: null,
		reminderTime: null,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
	};

	const bookmark = (overrides: Partial<SyncBookmark>): SyncBookmark => ({
		bookmarkId: "b",
		bookId: BOOK,
		word: 0,
		label: null,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	});

	async function bookRow(as = alice, bookId = BOOK) {
		const [row] = await db
			.select({
				wordPosition: syncBooks.wordPosition,
				contentRev: syncBooks.contentRev,
				updatedAt: syncBooks.updatedAt,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, as), eq(syncBooks.bookId, bookId)));
		return row;
	}

	async function highlightRows(as = alice) {
		return db
			.select({
				id: syncHighlights.highlightId,
				startWord: syncHighlights.startWord,
				startCharInWord: syncHighlights.startCharInWord,
				endWord: syncHighlights.endWord,
				endCharInWord: syncHighlights.endCharInWord,
				anchorSnapped: syncHighlights.anchorSnapped,
			})
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, as), eq(syncHighlights.deleted, false)))
			.orderBy(syncHighlights.highlightId);
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		await claimHandle(alice, `remapa_${run}`, "alice");
		await claimHandle(bob, `remapb_${run}`, "bob");
		await db.transaction((tx) => createFriendship(tx, alice, bob, new Date()));

		// Revision 1, with anchors on "three", "four" (deleted in revision 2) and "five".
		await push(
			alice,
			{
				books: [book({ wordPosition: THREE.rev1 })],
				highlights: [
					highlight({
						highlightId: "h-three",
						startWord: THREE.rev1,
						startCharInWord: 1,
						endWord: THREE.rev1,
						endCharInWord: 4,
					}),
					highlight({
						highlightId: "h-four",
						startWord: FOUR_REV1,
						startCharInWord: 1,
						endWord: FOUR_REV1,
						endCharInWord: 3,
					}),
				],
				readingSessions: [
					session({ sessionId: "s1", startWord: 1, endWord: FIVE.rev1, furthestWord: FOUR_REV1 }),
				],
				readingGoals: [goal],
				bookmarks: [bookmark({ bookmarkId: "b-four", word: FOUR_REV1 })],
			},
			REVS,
		);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: alice,
				sourceBookId: BOOK,
				recipientId: bob,
				via: "share",
			}),
		);
		bobBook = copy.bookId;
		await db.insert(syncHighlights).values({
			userId: bob,
			highlightId: "bob-three",
			bookId: bobBook,
			startWord: THREE.rev1,
			endWord: THREE.rev1,
			text: "three",
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		// The re-import: revision 2, its entry older than the stored position so
		// only the server's remap can move that. Highlights always travel in full,
		// so the re-importing client sends its own, already in revision 2.
		await push(
			alice,
			{
				books: [
					book({
						content: REV2_TEXT,
						fileSize: REV2_TEXT.length,
						wordCount: 6,
						contentRev: 2,
						revisionMap: REV2_MAP,
						wordPosition: 0,
						updatedAt: 500,
					}),
				],
				highlights: [
					highlight({ highlightId: "h-three", startWord: THREE.rev2, endWord: THREE.rev2 }),
				],
			},
			REVS,
		);
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncReadingSessions).where(inArray(syncReadingSessions.userId, all));
		await db.delete(syncReadingGoals).where(inArray(syncReadingGoals.userId, all));
		await db.delete(syncBookmarks).where(inArray(syncBookmarks.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
		await db.delete(user).where(inArray(user.id, all));
		await db
			.delete(socialHandle)
			.where(inArray(socialHandle.handle, [`remapa_${run}`, `remapb_${run}`]));
	});

	test("the re-import moves the stored position onto the same word without restamping it", async () => {
		expect(await bookRow()).toMatchObject({
			contentRev: 2,
			wordPosition: THREE.rev2,
			updatedAt: new Date(1_000),
		});
	});

	test("sessions, goals and bookmarks follow their words", async () => {
		const [s1] = await db
			.select()
			.from(syncReadingSessions)
			.where(eq(syncReadingSessions.userId, alice));
		expect(s1).toMatchObject({ startWord: 1, endWord: FIVE.rev2, updatedAt: new Date(1_000) });
		const [g] = await db.select().from(syncReadingGoals).where(eq(syncReadingGoals.userId, alice));
		expect(g).toMatchObject({ startWord: THREE.rev2, updatedAt: new Date(1_000) });
	});

	test("an anchor in deleted text snaps to the nearest surviving word and is flagged", async () => {
		// "four" sits one word from "three" and one from "five"; the tie goes forward.
		const [b] = await db.select().from(syncBookmarks).where(eq(syncBookmarks.userId, alice));
		expect(b).toMatchObject({ word: FIVE.rev2, anchorSnapped: true });
		const [s1] = await db
			.select()
			.from(syncReadingSessions)
			.where(eq(syncReadingSessions.userId, alice));
		expect(s1?.furthestWord).toBe(FIVE.rev2);
		const [g] = await db.select().from(syncReadingGoals).where(eq(syncReadingGoals.userId, alice));
		expect(g?.planStartWord).toBe(FIVE.rev2);
	});

	test("stored highlights move with a raised revision, the snapped ones flagged", async () => {
		// Bob's copy is still on revision 1; raise it inside a transaction that is rolled back.
		const moved = await db
			.transaction(async (tx) => {
				await tx.insert(syncHighlights).values({
					userId: bob,
					highlightId: "bob-four",
					bookId: bobBook,
					startWord: FOUR_REV1,
					startCharInWord: 1,
					endWord: FOUR_REV1,
					endCharInWord: 3,
					createdAt: new Date(),
					updatedAt: new Date(),
				});
				const raise = book({
					bookId: bobBook,
					content: REV2_TEXT,
					wordCount: 6,
					contentRev: 2,
				});
				await anchorsAtRowRevisions(
					tx,
					bob,
					{ books: [raise], highlights: [], readingSessions: [] },
					new Map([[bobBook, { originUserId: alice, originBookId: BOOK, rev: 2 }]]),
					true,
				);
				const rows = await tx
					.select({
						id: syncHighlights.highlightId,
						startWord: syncHighlights.startWord,
						startCharInWord: syncHighlights.startCharInWord,
						endWord: syncHighlights.endWord,
						endCharInWord: syncHighlights.endCharInWord,
						anchorSnapped: syncHighlights.anchorSnapped,
					})
					.from(syncHighlights)
					.where(eq(syncHighlights.userId, bob))
					.orderBy(syncHighlights.highlightId);
				throw new RolledBack(rows);
			})
			.catch((e: unknown) => (e instanceof RolledBack ? e.rows : Promise.reject(e)));
		expect(moved).toEqual([
			{
				id: "bob-four",
				startWord: FIVE.rev2,
				startCharInWord: 0,
				endWord: FIVE.rev2,
				endCharInWord: 0,
				anchorSnapped: true,
			},
			{
				id: "bob-three",
				startWord: THREE.rev2,
				startCharInWord: 0,
				endWord: THREE.rev2,
				endCharInWord: 0,
				anchorSnapped: false,
			},
		]);
		expect(await highlightRows(bob)).toEqual([
			expect.objectContaining({ id: "bob-three", startWord: THREE.rev1 }),
		]);
	});

	test("an app still on revision 1 (and the ESP32 position it relays) lands on the same words", async () => {
		// Without the capability the app only holds revision 1: it converts the
		// device's byte offset through that text's word index and pushes the word.
		await push(alice, {
			books: [book({ content: undefined, wordPosition: THREE.rev1, updatedAt: 3_000 })],
			highlights: [
				highlight({
					highlightId: "h-three",
					startWord: THREE.rev1,
					startCharInWord: 1,
					endWord: FIVE.rev1,
					endCharInWord: 2,
					updatedAt: 3_000,
				}),
				// The re-import tombstoned "h-four"; this device's stale copy cannot bring it back.
				highlight({ highlightId: "h-four", startWord: FOUR_REV1, endWord: FOUR_REV1 }),
				highlight({ highlightId: "h-four-new", startWord: FOUR_REV1, endWord: FOUR_REV1 }),
				highlight({ highlightId: "h-old", startWord: 0, endWord: 1, endCharInWord: 2 }),
			],
			readingSessions: [
				session({ sessionId: "s2", startWord: THREE.rev1, endWord: FOUR_REV1, updatedAt: 3_000 }),
			],
			bookmarks: [bookmark({ bookmarkId: "b-five", word: FIVE.rev1, updatedAt: 3_000 })],
		});
		expect(await bookRow()).toMatchObject({ contentRev: 2, wordPosition: THREE.rev2 });
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-four-new", startWord: FIVE.rev2, anchorSnapped: true }),
			{
				id: "h-old",
				startWord: 0,
				startCharInWord: 0,
				endWord: 1,
				endCharInWord: 2,
				anchorSnapped: false,
			},
			{
				id: "h-three",
				startWord: THREE.rev2,
				startCharInWord: 1,
				endWord: FIVE.rev2,
				endCharInWord: 2,
				anchorSnapped: false,
			},
		]);
		const [s2] = await db
			.select()
			.from(syncReadingSessions)
			.where(and(eq(syncReadingSessions.userId, alice), eq(syncReadingSessions.sessionId, "s2")));
		expect(s2).toMatchObject({ startWord: THREE.rev2, endWord: FIVE.rev2 });
		const [b5] = await db
			.select()
			.from(syncBookmarks)
			.where(and(eq(syncBookmarks.userId, alice), eq(syncBookmarks.bookmarkId, "b-five")));
		expect(b5).toMatchObject({ word: FIVE.rev2, anchorSnapped: false });
	});

	test("a client on the row's revision is taken as it is", async () => {
		await push(
			alice,
			{
				books: [
					book({
						content: undefined,
						contentRev: 2,
						contentHash: REV2_HASH,
						wordPosition: 5,
						updatedAt: 4_000,
					}),
				],
				highlights: [highlight({ highlightId: "h-four", startWord: 5, endWord: 5 })],
			},
			REVS,
		);
		expect(await bookRow()).toMatchObject({ wordPosition: 5 });
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-four", startWord: 5, endWord: 5, anchorSnapped: false }),
		]);
	});

	test("a device with revisions that has not pulled the new one pushes in the old one", async () => {
		await push(
			alice,
			{
				books: [
					book({ content: undefined, contentRev: 1, wordPosition: THREE.rev1, updatedAt: 5_000 }),
				],
				highlights: [
					highlight({
						highlightId: "h-cap",
						startWord: FOUR_REV1,
						endWord: FOUR_REV1,
						updatedAt: 5_000,
					}),
				],
			},
			REVS,
		);
		expect(await bookRow()).toMatchObject({ contentRev: 2, wordPosition: THREE.rev2 });
		// What the client lacks of revision 2, like "h-four", is no deletion: it never pulled it.
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-cap", startWord: FIVE.rev2, anchorSnapped: true }),
			expect.objectContaining({ id: "h-four", startWord: 5, anchorSnapped: false }),
		]);
	});

	test("a pull tells the client which highlights the remap snapped", async () => {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers: REVS }),
			context: { user: { id: alice } },
		});
		const data = (await res.json()) as SyncResponse;
		const flags = Object.fromEntries(data.highlights.map((h) => [h.highlightId, h.anchorSnapped]));
		expect(flags).toMatchObject({ "h-cap": true, "h-four": false });
		expect(data.bookmarks?.find((b) => b.bookmarkId === "b-five")?.anchorSnapped).toBe(false);
	});

	test("a snapped highlight stays flagged while pushes leave it where the remap put it", async () => {
		await push(
			alice,
			{
				books: [
					book({
						content: undefined,
						contentRev: 2,
						contentHash: REV2_HASH,
						wordPosition: THREE.rev2,
						updatedAt: 6_000,
					}),
				],
				highlights: [
					highlight({
						highlightId: "h-cap",
						startWord: FIVE.rev2,
						endWord: FIVE.rev2,
						note: "kept",
					}),
				],
			},
			REVS,
		);
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-cap", startWord: FIVE.rev2, anchorSnapped: true }),
		]);
		await push(
			alice,
			{
				books: [
					book({
						content: undefined,
						contentRev: 2,
						contentHash: REV2_HASH,
						wordPosition: THREE.rev2,
						updatedAt: 7_000,
					}),
				],
				highlights: [
					highlight({ highlightId: "h-cap", startWord: THREE.rev2, endWord: THREE.rev2 }),
				],
			},
			REVS,
		);
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-cap", startWord: THREE.rev2, anchorSnapped: false }),
		]);
	});

	test("the discussion gate compares across revisions in the pinned one", async () => {
		// Revision 2 puts 300 new words in front, so each old word moves 300 on,
		// further than the gate's lookahead.
		const LONG = "eeee0005";
		const old = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");
		const prefix = Array.from({ length: 300 }, (_, i) => `n${i}`).join(" ");
		const longBook = (o: Partial<SyncBook>) =>
			book({ bookId: LONG, content: old, fileSize: old.length, wordCount: 400, ...o });
		await push(alice, { books: [longBook({})] }, REVS);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: alice,
				sourceBookId: LONG,
				recipientId: bob,
				via: "share",
			}),
		);
		const fresh = `${prefix} ${old}`;
		await push(
			alice,
			{
				books: [
					longBook({
						content: fresh,
						fileSize: fresh.length,
						wordCount: 700,
						contentRev: 2,
						revisionMap: { fromRev: 1, runs: [{ from: 0, to: 300, length: 400 }] },
					}),
				],
			},
			REVS,
		);
		const { buddyReadId } = await createBuddyRead(alice, { bookId: LONG, inviteeIds: [bob] });
		const invite = (await listInbox(bob, null)).items.find(
			(i) =>
				i.type === "buddy_read_invite" &&
				i.subject?.kind === "buddy_read_invite" &&
				i.subject.buddyReadId === buddyReadId,
		);
		const inviteId = invite?.subject?.kind === "buddy_read_invite" ? invite.subject.inviteId : "";
		await respondToBuddyReadInvite(bob, inviteId, "accept");
		const at = (w: number) => ({
			kind: "range" as const,
			startWord: w,
			endWord: w,
			startCharInWord: 0,
			endCharInWord: 0,
		});
		// Pinned 310 is Bob's word 10, inside his lookahead from word 0; pinned 600 is his word 300, beyond it.
		await postComment(alice, { buddyReadId, anchor: at(310), body: "near" });
		await postComment(alice, { buddyReadId, anchor: at(600), body: "far" });

		const forBob = await getDiscussion(bob, buddyReadId);
		expect(forBob.items.map((i) => [i.kind, i.startWord])).toEqual([["comment", 10]]);
		expect(forBob).toMatchObject({ hiddenAhead: 1, nextUnlockWord: 50, furthestWord: 0 });
		expect(copy.bookId).toBeTruthy();
	});

	test("a buddy read pins the host's revision and members on revision 1 meet on the same words", async () => {
		const { buddyReadId } = await createBuddyRead(alice, { bookId: BOOK, inviteeIds: [bob] });
		const [read] = await db.select().from(buddyRead).where(eq(buddyRead.id, buddyReadId));
		expect(read?.contentRev).toBe(2);
		const [invite] = (await listInbox(bob, null)).items.filter(
			(i) => i.type === "buddy_read_invite",
		);
		const inviteId = invite?.subject?.kind === "buddy_read_invite" ? invite.subject.inviteId : "";
		const joined = await respondToBuddyReadInvite(bob, inviteId, "accept");
		expect(joined.bookId).toBe(bobBook);
		expect(await bookRow(bob, bobBook)).toMatchObject({ contentRev: 1 });

		// Bob, on revision 1, comments on "three" and has read up to it.
		await db
			.update(syncBooks)
			.set({ wordPosition: THREE.rev1 })
			.where(and(eq(syncBooks.userId, bob), eq(syncBooks.bookId, bobBook)));
		const range = { kind: "range" as const, startCharInWord: 1, endCharInWord: 3 };
		await postComment(bob, {
			buddyReadId,
			anchor: { ...range, startWord: THREE.rev1, endWord: THREE.rev1 },
			body: "bob on three",
		});
		await shareHighlight(bob, { buddyReadId, highlightId: "bob-three" });
		const [stored] = await db
			.select()
			.from(buddyReadComment)
			.where(eq(buddyReadComment.buddyReadId, buddyReadId));
		expect(stored).toMatchObject({ startWord: THREE.rev2, startCharInWord: 1, endCharInWord: 3 });

		// Alice, on revision 2, sees it on "three" of her text.
		const forAlice = await getDiscussion(alice, buddyReadId);
		expect(forAlice.items.map((i) => [i.kind, i.startWord, i.endWord])).toEqual([
			["comment", THREE.rev2, THREE.rev2],
			["highlight", THREE.rev2, THREE.rev2],
		]);
		expect(forAlice.items[0]).toMatchObject({ startCharInWord: 1, endCharInWord: 3 });

		// Alice comments on "five" of revision 2; Bob sees both on his revision-1 words.
		await postComment(alice, {
			buddyReadId,
			anchor: { ...range, startWord: FIVE.rev2, endWord: FIVE.rev2 },
			body: "alice on five",
		});
		const forBob = await getDiscussion(bob, buddyReadId);
		expect(forBob.items.map((i) => [i.kind, i.startWord])).toEqual([
			["comment", THREE.rev1],
			["highlight", THREE.rev1],
			["comment", FIVE.rev1],
		]);
		// Alice on a released app holds revision 1 whatever her row says, and is shown its words.
		const forAliceOnOldApp = await getDiscussion(alice, buddyReadId, new Date(), 1);
		expect(forAliceOnOldApp.items.map((i) => [i.kind, i.startWord])).toEqual([
			["comment", THREE.rev1],
			["highlight", THREE.rev1],
			["comment", FIVE.rev1],
		]);
		// Her comment from that app is counted in revision 1, and a range over the
		// word revision 2 dropped shrinks onto the words that survive.
		await postComment(
			alice,
			{
				buddyReadId,
				anchor: { ...range, startWord: THREE.rev1, endWord: FOUR_REV1 },
				body: "alice on three and four",
			},
			new Date(),
			1,
		);
		const [oldApp] = await db
			.select()
			.from(buddyReadComment)
			.where(
				and(
					eq(buddyReadComment.buddyReadId, buddyReadId),
					eq(buddyReadComment.body, "alice on three and four"),
				),
			);
		expect(oldApp).toMatchObject({
			startWord: THREE.rev2,
			startCharInWord: 1,
			endWord: THREE.rev2,
			endCharInWord: 0,
		});
		const seenByBob = (await getDiscussion(bob, buddyReadId)).items.find(
			(i) => i.kind === "comment" && i.body === "alice on three and four",
		);
		expect(seenByBob).toMatchObject({ startWord: THREE.rev1, endWord: THREE.rev1 });
		// Bob's furthest word is kept in the pinned revision and shown in his.
		expect(forBob.furthestWord).toBe(THREE.rev1);
		const [member] = await db
			.select({ furthestWord: buddyReadMember.furthestWord })
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, buddyReadId), eq(buddyReadMember.userId, bob)));
		expect(member?.furthestWord).toBe(THREE.rev2);
	});

	test("anchors claimed in a revision the server cannot place are left out and reported", async () => {
		// Bob's copy is on revision 1; only the origin's owner may introduce revision 3,
		// so his content is not taken, and nothing leads from revision 3's words to the row's.
		const res = await push(
			bob,
			{
				books: [
					book({
						bookId: bobBook,
						content: REV2_TEXT,
						fileSize: REV2_TEXT.length,
						wordCount: 6,
						contentRev: 3,
						revisionMap: { fromRev: 2, runs: [{ from: 0, to: 0, length: 6 }] },
						wordPosition: THREE.rev2,
						updatedAt: 9_000,
					}),
				],
				highlights: [
					highlight({
						highlightId: "bob-ahead",
						bookId: bobBook,
						startWord: THREE.rev2,
						endWord: THREE.rev2,
					}),
				],
			},
			REVS,
		);
		await expect(res.json()).resolves.toMatchObject({ unplacedAnchorBookIds: [bobBook] });
		expect(await bookRow(bob, bobBook)).toMatchObject({ contentRev: 1, wordPosition: THREE.rev1 });
		expect((await highlightRows(bob)).map((h) => h.id)).not.toContain("bob-ahead");
	});

	test("once placed, the next push brings the highlights, bookmarks and goals the unplaced one left out", async () => {
		const held = await highlightRows(bob);
		const res = await push(
			bob,
			{
				books: [
					book({
						bookId: bobBook,
						content: undefined,
						contentRev: 1,
						wordPosition: THREE.rev1,
						updatedAt: 9_000,
					}),
				],
				highlights: [
					...held.map((h) =>
						highlight({
							highlightId: h.id,
							bookId: bobBook,
							startWord: h.startWord,
							endWord: h.endWord,
						}),
					),
					highlight({
						highlightId: "bob-ahead",
						bookId: bobBook,
						startWord: THREE.rev1,
						endWord: THREE.rev1,
					}),
				],
				bookmarks: [bookmark({ bookmarkId: "bob-mark", bookId: bobBook, word: THREE.rev1 })],
				readingGoals: [{ ...goal, goalId: "bob-goal", bookId: bobBook }],
			},
			REVS,
		);
		expect(res.status).toBe(204);
		expect(await highlightRows(bob)).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: "bob-ahead", startWord: THREE.rev1 })]),
		);
		const marks = await db.select().from(syncBookmarks).where(eq(syncBookmarks.userId, bob));
		expect(marks).toEqual([expect.objectContaining({ bookmarkId: "bob-mark", word: THREE.rev1 })]);
		const goals = await db.select().from(syncReadingGoals).where(eq(syncReadingGoals.userId, bob));
		expect(goals).toEqual([expect.objectContaining({ goalId: "bob-goal", startWord: THREE.rev1 })]);
	});

	test("a claim of a recorded revision with another text's hash moves no anchor and waits with the entry", async () => {
		const before = await bookRow();
		const highlightsBefore = await highlightRows();
		const res = await push(
			alice,
			{
				books: [
					book({
						content: undefined,
						contentRev: 2,
						contentHash: hashOf("another importer's revision 2"),
						title: "Renamed elsewhere",
						wordPosition: 0,
						updatedAt: 20_000,
					}),
				],
				highlights: [highlight({ highlightId: "h-wrong-text", startWord: 1, endWord: 1 })],
				bookmarks: [bookmark({ bookmarkId: "b-wrong-text", word: 1 })],
			},
			REVS,
		);
		await expect(res.json()).resolves.toMatchObject({ unplacedAnchorBookIds: [BOOK] });
		// The stamp too: a newer one would make every other device adopt this position.
		expect(await bookRow()).toEqual(before);
		const [{ title }] = await db
			.select({ title: syncBooks.title })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, alice), eq(syncBooks.bookId, BOOK)));
		// The title rides on the position's stamp, which stays as stored; the
		// device keeps its newer one and pushes the title again once placed.
		expect(title).toBe("Revised");
		// What the push lacks of the book's highlights is no deletion either.
		expect(await highlightRows()).toEqual(highlightsBefore);
		const marks = await db.select().from(syncBookmarks).where(eq(syncBookmarks.userId, alice));
		expect(marks.map((m) => m.bookmarkId)).not.toContain("b-wrong-text");
	});

	test("a waiting entry from a client without metadata stamps still lands its rating on the device's stamp", async () => {
		const stamps = () =>
			db
				.select({
					updatedAt: syncBooks.updatedAt,
					metadataUpdatedAt: syncBooks.metadataUpdatedAt,
					rating: syncBooks.rating,
				})
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, alice), eq(syncBooks.bookId, BOOK)));
		const [before] = await stamps();
		const later =
			Math.max(before.updatedAt.getTime(), before.metadataUpdatedAt?.getTime() ?? 0) + 1_000;
		const res = await push(
			alice,
			{
				books: [
					book({
						content: undefined,
						contentRev: 2,
						contentHash: hashOf("another importer's revision 2"),
						rating: 7,
						wordPosition: 0,
						updatedAt: later,
					}),
				],
			},
			REVS,
		);
		await expect(res.json()).resolves.toMatchObject({ unplacedAnchorBookIds: [BOOK] });
		expect((await stamps())[0]).toEqual({
			updatedAt: before.updatedAt,
			metadataUpdatedAt: new Date(later),
			rating: 7,
		});
	});

	test("a range over deleted words shrinks onto the words that survive", async () => {
		// "three four" in revision 1; "four" is gone in revision 2, so the range ends on "three".
		await push(alice, {
			books: [book({ content: undefined, wordPosition: THREE.rev1, updatedAt: 21_000 })],
			highlights: [
				highlight({
					highlightId: "h-inward",
					startWord: THREE.rev1,
					startCharInWord: 1,
					endWord: FOUR_REV1,
					endCharInWord: 2,
					updatedAt: 21_000,
				}),
			],
		});
		expect((await highlightRows()).find((h) => h.id === "h-inward")).toEqual({
			id: "h-inward",
			startWord: THREE.rev2,
			startCharInWord: 1,
			endWord: THREE.rev2,
			endCharInWord: 0,
			anchorSnapped: true,
		});
	});

	test("a claim above the account's own revision is not taken, whatever hash it presents", async () => {
		// Revision 2 is recorded for the origin, but Bob's copy never stored it, so
		// none of his clients can hold it.
		expect(await bookRow(bob, bobBook)).toMatchObject({ contentRev: 1 });
		const res = await push(
			bob,
			{
				books: [
					book({
						bookId: bobBook,
						content: undefined,
						contentRev: 2,
						contentHash: REV2_HASH,
						wordPosition: FIVE.rev2,
						updatedAt: 30_000,
					}),
				],
				highlights: [
					highlight({
						highlightId: "bob-above",
						bookId: bobBook,
						startWord: FIVE.rev2,
						endWord: FIVE.rev2,
					}),
				],
				readingSessions: [session({ sessionId: "bob-above", bookId: bobBook })],
			},
			REVS,
		);
		await expect(res.json()).resolves.toMatchObject({ unplacedAnchorBookIds: [bobBook] });
		expect(await bookRow(bob, bobBook)).toMatchObject({ contentRev: 1, wordPosition: THREE.rev1 });
		expect((await highlightRows(bob)).map((h) => h.id)).not.toContain("bob-above");
		const sessions = await db
			.select()
			.from(syncReadingSessions)
			.where(eq(syncReadingSessions.userId, bob));
		expect(sessions).toEqual([]);
	});

	describe("a deleted revised book", () => {
		async function sessionRow(sessionId: string) {
			const [row] = await db
				.select()
				.from(syncReadingSessions)
				.where(
					and(eq(syncReadingSessions.userId, alice), eq(syncReadingSessions.sessionId, sessionId)),
				);
			return row;
		}

		// THREE moves between the revisions, so a translated sitting would show.
		test("keeps the sittings pushed with its deletion, as counted", async () => {
			const res = await push(alice, {
				books: [book({ content: undefined, deleted: true, updatedAt: 40_000 })],
				readingSessions: [
					session({ sessionId: "s-deleting", startWord: 1, endWord: THREE.rev1, wordsRead: 2 }),
				],
			});
			const body: Partial<SyncPushStamps> = res.status === 204 ? {} : await res.json();
			expect(body.unplacedAnchorBookIds).toBeUndefined();
			expect(await bookRow()).toMatchObject({ contentRev: 2 });
			expect(await sessionRow("s-deleting")).toMatchObject({
				startWord: 1,
				endWord: THREE.rev1,
				wordsRead: 2,
			});
		});

		test("keeps later sittings from any client, untranslated", async () => {
			await push(
				alice,
				{ readingSessions: [session({ sessionId: "s-after-cap", endWord: FIVE.rev2 })] },
				REVS,
			);
			await push(alice, {
				readingSessions: [session({ sessionId: "s-after-old", endWord: THREE.rev1 })],
			});
			expect(await sessionRow("s-after-cap")).toMatchObject({ endWord: FIVE.rev2 });
			expect(await sessionRow("s-after-old")).toMatchObject({ endWord: THREE.rev1 });
		});

		test("sends its sittings to every client, with the tombstone", async () => {
			const pull = async (headers: Record<string, string>) => {
				const res = await syncHandlers.GET({
					request: new Request("https://lesefluss.test/api/sync", { headers }),
					context: { user: { id: alice } },
				});
				expect(res.ok).toBe(true);
				return (await res.json()) as SyncResponse;
			};
			for (const headers of [{}, REVS]) {
				const data = await pull(headers);
				expect(data.books.find((b) => b.bookId === BOOK)).toMatchObject({ deleted: true });
				expect((data.readingSessions ?? []).map((r) => r.sessionId)).toEqual(
					expect.arrayContaining(["s1", "s2", "s-deleting", "s-after-cap", "s-after-old"]),
				);
			}
		});
	});
});
