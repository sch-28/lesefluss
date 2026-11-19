// @vitest-environment node
//
// The revision drill: anchors of every kind, from clients on either revision,
// land on the same words after a book is re-imported as a new revision.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import type {
	BookRevisionMap,
	SyncBook,
	SyncBookmark,
	SyncHighlight,
	SyncPayload,
	SyncReadingGoal,
	SyncReadingSession,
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
					[raise],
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
				books: [book({ content: undefined, contentRev: 2, wordPosition: 5, updatedAt: 4_000 })],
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
		expect(await highlightRows()).toEqual([
			expect.objectContaining({ id: "h-cap", startWord: FIVE.rev2, anchorSnapped: true }),
		]);
	});

	test("a snapped highlight stays flagged while pushes leave it where the remap put it", async () => {
		await push(
			alice,
			{
				books: [
					book({ content: undefined, contentRev: 2, wordPosition: THREE.rev2, updatedAt: 6_000 }),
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
					book({ content: undefined, contentRev: 2, wordPosition: THREE.rev2, updatedAt: 7_000 }),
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
		// Bob's furthest word is kept in the pinned revision and shown in his.
		expect(forBob.furthestWord).toBe(THREE.rev1);
		const [member] = await db
			.select({ furthestWord: buddyReadMember.furthestWord })
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, buddyReadId), eq(buddyReadMember.userId, bob)));
		expect(member?.furthestWord).toBe(THREE.rev2);
	});

	test("anchors claimed in a revision whose content did not land are stored in the row's", async () => {
		// Bob's copy is on revision 1; only the origin's owner may introduce revision 3,
		// so his content is not taken, but his anchors arrive in revision 3's words.
		await push(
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
		expect(await bookRow(bob, bobBook)).toMatchObject({ contentRev: 1, wordPosition: THREE.rev1 });
		expect(await highlightRows(bob)).toEqual([
			expect.objectContaining({ id: "bob-ahead", startWord: THREE.rev1, anchorSnapped: false }),
		]);
	});
});
