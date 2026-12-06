// @vitest-environment node
//
// LESE-268.10: buddy-read comments pinned to a spot on a page, against a real
// Postgres database. Skipped when DATABASE_URL is unset.
// The tests build on each other's state in file order; run the file, not single tests.
import { randomUUID } from "node:crypto";
import {
	type DiscussionComment,
	type DiscussionPage,
	PAGE_COMMENTS_CAPABILITY,
	PostCommentBodySchema,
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
	socialNotice,
	socialNotification,
	socialTakedown,
	syncBooks,
} from "~/db/schema";
import { decideNotice } from "~/lib/moderation/decide";
import { createNotice } from "~/lib/moderation/notices";
import { composePush } from "~/lib/push/compose";
import { Route as DiscussionRoute } from "~/routes/api/social/buddy-read-discussion";
import { addReaction, getDiscussion, postComment, replyToComment } from "./buddy-read-discussion";
import { createBuddyRead, respondToBuddyReadInvite } from "./buddy-reads";
import { SHOWN_PAGES_PAST_SYNCED } from "./discussion-gate";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const SHA = "e".repeat(64);
const PAGES = 10;
const ban = { ban: vi.fn(async () => {}), unban: vi.fn(async () => {}) };
const CAPABLE = new Set([PAGE_COMMENTS_CAPABILITY]);
// A 3.0 build from before page comments: it reads page books, but not pins.
const OLD_APP = "tokenizer:v2,book-revisions,book-format:v1,page-books:v1";

type Handler = (ctx: {
	request: Request;
	context: { user: { id: string }; session: { id: string } };
}) => Promise<Response>;
const discussionGet = (
	DiscussionRoute.options.server as unknown as { handlers: Record<string, Handler> }
).handlers.GET as Handler;

describe.skipIf(!hasDb)("page comments (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const pia = `test-pgc-pia-${run}`;
	const rosa = `test-pgc-rosa-${run}`;
	const all = [pia, rosa];
	let readId = "";
	let commentId = "";

	function pageRow(userId: string, bookId: string): typeof syncBooks.$inferInsert {
		return {
			userId,
			bookId,
			originUserId: userId,
			originBookId: bookId,
			title: "Comic",
			author: null,
			content: null,
			wordCount: PAGES * 1000,
			wordPosition: 0,
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "ltr", coverAlone: true },
			updatedAt: new Date(Date.now() - 86_400_000),
		};
	}
	const setPosition = (userId: string, bookId: string, wordPosition: number) =>
		db
			.update(syncBooks)
			.set({ wordPosition })
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	const asRosa = (shownThroughPage?: number) =>
		getDiscussion(rosa, readId, new Date(), undefined, { capabilities: CAPABLE, shownThroughPage });
	const pageComments = (page: DiscussionPage) =>
		page.items.filter((i): i is DiscussionComment => i.kind === "comment");
	async function viaRoute(userId: string, capabilities: string | null, query = "") {
		const headers = capabilities === null ? undefined : { "X-Sync-Capabilities": capabilities };
		const request = new Request(
			`https://lesefluss.test/api/social/buddy-read-discussion?id=${readId}${query}`,
			{ headers },
		);
		const res = await discussionGet({
			request,
			context: { user: { id: userId }, session: { id: `s-${userId}` } },
		});
		expect(res.status).toBe(200);
		return (await res.json()) as DiscussionPage;
	}

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })));
		await claimHandle(pia, `pia_${run}`, "pia");
		await claimHandle(rosa, `rosa_${run}`, "rosa");
		await db.transaction((tx) => createFriendship(tx, pia, rosa, new Date()));
		await db.insert(syncBooks).values([pageRow(pia, "pg000001"), pageRow(rosa, "pg000002")]);
		({ buddyReadId: readId } = await createBuddyRead(pia, {
			bookId: "pg000001",
			inviteeIds: [rosa],
		}));
		const invite = await db.query.buddyReadInvite.findFirst({
			where: (t, { and, eq }) => and(eq(t.buddyReadId, readId), eq(t.inviteeId, rosa)),
		});
		if (!invite) throw new Error("no invite");
		await respondToBuddyReadInvite(rosa, invite.id, "accept");
		await setPosition(pia, "pg000001", 8_000);
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotice).where(inArray(socialNotice.targetUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(socialTakedown).where(inArray(socialTakedown.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("a pin is a page and a spot within 0..1, refused otherwise", () => {
		const parse = (anchor: unknown) =>
			PostCommentBodySchema.safeParse({ buddyReadId: randomUUID(), anchor, body: "hi" }).success;
		expect(parse({ kind: "page", page: 3, x: 0, y: 1 })).toBe(true);
		expect(parse({ kind: "page", page: 3, x: 1.01, y: 0.5 })).toBe(false);
		expect(parse({ kind: "page", page: 3, x: -0.1, y: 0.5 })).toBe(false);
		expect(parse({ kind: "page", page: 3, x: Number.NaN, y: 0.5 })).toBe(false);
		expect(parse({ kind: "page", page: 3, x: 0.5, y: Number.POSITIVE_INFINITY })).toBe(false);
		expect(parse({ kind: "page", page: 1.5, x: 0.5, y: 0.5 })).toBe(false);
		expect(parse({ kind: "page", page: -1, x: 0.5, y: 0.5 })).toBe(false);
		expect(parse({ kind: "page", page: 10_000_000, x: 0.5, y: 0.5 })).toBe(false);
	});

	test("the server takes a pin only on one of the book's pages", async () => {
		const post = (anchor: Parameters<typeof postComment>[1]["anchor"]) =>
			postComment(pia, { buddyReadId: readId, anchor, body: "Look at this panel" });
		await expect(post({ kind: "page", page: PAGES, x: 0.5, y: 0.5 })).rejects.toMatchObject({
			code: "invalid_anchor",
		});
		({ commentId } = await post({ kind: "page", page: 5, x: 0.25, y: 0.4 }));
		const [row] = await db
			.select()
			.from(buddyReadComment)
			.where(eq(buddyReadComment.id, commentId));
		expect(row).toMatchObject({ anchorKind: "page", startWord: 5_000, endWord: 5_000 });
	});

	test("a page comment stays hidden until the member reaches its page, then shows at its spot", async () => {
		await setPosition(rosa, "pg000002", 2_000);
		const before = await asRosa();
		expect(pageComments(before)).toHaveLength(0);
		expect(before.hiddenAhead).toBe(1);
		expect(before.nextUnlockWord).toBe(5_000);
		expect(before.ahead).toEqual([
			expect.objectContaining({ author: expect.objectContaining({ handle: `pia_${run}` }) }),
		]);
		expect(before.ahead?.[0]?.furthestWord).toBe(8_000);
		expect(JSON.stringify(before)).not.toContain("Look at this panel");
		// Far into page 4 is still before page 5: no lookahead as for words.
		await setPosition(rosa, "pg000002", 4_999);
		expect(pageComments(await asRosa())).toHaveLength(0);
	});

	test("a member ahead is named at the page she is on, not the second page of her double page", async () => {
		await setPosition(rosa, "pg000002", 2_000);
		const piaRow = and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, pia));
		const [before] = await db
			.select({ furthestWord: buddyReadMember.furthestWord })
			.from(buddyReadMember)
			.where(piaRow);
		// Pia's double page showed pages 8 and 9: her furthest reached page 9, her position is page 8.
		await db.update(buddyReadMember).set({ furthestWord: 9_000 }).where(piaRow);
		try {
			expect((await asRosa()).ahead?.[0]?.furthestWord).toBe(8_000);
		} finally {
			await db
				.update(buddyReadMember)
				.set({ furthestWord: before?.furthestWord ?? 0 })
				.where(piaRow);
		}
	});

	test("a shown page is heeded only from a page book, never to unlock a text book's comments early", async () => {
		const setUnit = (positionUnit: "word" | "page") =>
			db
				.update(syncBooks)
				.set({ positionUnit })
				.where(and(eq(syncBooks.userId, rosa), eq(syncBooks.bookId, "pg000002")));
		await setUnit("word");
		try {
			expect(pageComments(await asRosa(9))).toHaveLength(0);
			const [member] = await db
				.select({ furthestWord: buddyReadMember.furthestWord })
				.from(buddyReadMember)
				.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, rosa)));
			expect(member?.furthestWord).toBe(4_999);
		} finally {
			await setUnit("page");
		}
	});

	test("every page a strip shows counts as reached, at most a screen past the synced progress", async () => {
		const furthest = async () => {
			const [member] = await db
				.select({ furthestWord: buddyReadMember.furthestWord })
				.from(buddyReadMember)
				.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, rosa)));
			return member?.furthestWord;
		};
		const saved = async () => {
			const [row] = await db
				.select({ wordPosition: syncBooks.wordPosition })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, rosa), eq(syncBooks.bookId, "pg000002")));
			return row?.wordPosition;
		};
		await setPosition(rosa, "pg000002", 0);
		// Saved on page 0, the strip shows through page 9: heeded up to page 0 + SHOWN_PAGES_PAST_SYNCED.
		const shown = pageComments(await asRosa(9));
		expect(SHOWN_PAGES_PAST_SYNCED).toBe(5);
		expect(await furthest()).toBe(5_000);
		expect(shown).toHaveLength(1);
		expect(shown[0]).toMatchObject({
			anchorKind: "page",
			startWord: 5_000,
			pin: { page: 5, x: 0.25, y: 0.4 },
		});
		expect(await saved()).toBe(0);
		// Repeated asks do not walk the bound forward from what they unlocked.
		await asRosa(9);
		expect(await furthest()).toBe(5_000);
		expect(await saved()).toBe(0);
	});

	test("a bad through in the request is ignored, never an unlock", async () => {
		// Saved on page 4, a lenient parse of 9e9 or 12345678 would reach page 9.
		await setPosition(rosa, "pg000002", 4_000);
		for (const through of ["-1", "1.5", "9e9", "12345678", "abc", ""]) {
			await viaRoute(
				rosa,
				`${OLD_APP},${PAGE_COMMENTS_CAPABILITY}`,
				`&through=${encodeURIComponent(through)}`,
			);
		}
		const [member] = await db
			.select({ furthestWord: buddyReadMember.furthestWord })
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, rosa)));
		expect(member?.furthestWord).toBe(5_000);
		await viaRoute(rosa, `${OLD_APP},${PAGE_COMMENTS_CAPABILITY}`, "&through=6");
		const [after] = await db
			.select({ furthestWord: buddyReadMember.furthestWord })
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, rosa)));
		expect(after?.furthestWord).toBe(6_000);
	});

	test("an app without page comments is never sent one, not even as a count", async () => {
		await postComment(pia, {
			buddyReadId: readId,
			anchor: { kind: "page", page: 9, x: 0.9, y: 0.1 },
			body: "The last page",
		});
		const capable = await viaRoute(rosa, `${OLD_APP},${PAGE_COMMENTS_CAPABILITY}`, "&through=5");
		expect(pageComments(capable)).toHaveLength(1);
		expect(capable.hiddenAhead).toBe(1);
		for (const header of [OLD_APP, null]) {
			const old = await viaRoute(rosa, header, "&through=9");
			expect(old.items).toEqual([]);
			expect(old.hiddenAhead).toBe(0);
			expect(old.nextUnlockWord).toBeNull();
			expect(JSON.stringify(old)).not.toContain("panel");
		}
	});

	test("a reply takes over the page comment's spot and unlocks with it", async () => {
		await replyToComment(rosa, { parentId: commentId, body: "No way" });
		const [comment] = pageComments(await asRosa());
		expect(comment?.replies.map((r) => r.body)).toEqual(["No way"]);
		expect(comment?.replies[0]).toMatchObject({ startWord: 5_000 });
	});

	test("a page comment takes no reactions", async () => {
		await expect(addReaction(rosa, { commentId, emoji: "👍" })).rejects.toMatchObject({
			code: "not_found",
		});
	});

	test("a reply push previews a page comment's reply only once the recipient reached its page", async () => {
		await setPosition(rosa, "pg000002", 4_000);
		const { commentId: rosaComment } = await postComment(rosa, {
			buddyReadId: readId,
			anchor: { kind: "page", page: 7, x: 0.5, y: 0.5 },
			body: "Waiting here",
		});
		await replyToComment(pia, { parentId: rosaComment, body: "Secret of page seven" });
		// Only a recipient with a push token gets an outbox row; this is the row the drain would hand over.
		const row = {
			id: randomUUID(),
			dedupeKey: `reply:${rosaComment}`,
			recipientId: rosa,
			actorId: pia,
			type: "buddy_read_reply",
			subjectId: rosaComment,
			createdAt: new Date(),
			sendAfter: new Date(),
		};
		const early = await composePush(db, row, new Date());
		expect(early?.body).toBe("Replied to your comment");
		expect(JSON.stringify(early)).not.toContain("Secret");

		await setPosition(rosa, "pg000002", 7_000);
		expect((await composePush(db, row, new Date()))?.body).toBe("Secret of page seven");
	});

	test("a page comment cannot be reported, so its text never reaches a notice, by a member who has not reached its page", async () => {
		const [lastPage] = await db
			.select({ id: buddyReadComment.id })
			.from(buddyReadComment)
			.where(
				and(eq(buddyReadComment.buddyReadId, readId), eq(buddyReadComment.body, "The last page")),
			);
		if (!lastPage) throw new Error("no page 9 comment");
		await setPosition(rosa, "pg000002", 7_000);
		const report = () =>
			createNotice(rosa, {
				targetType: "buddy_read_comment",
				targetUserId: pia,
				subjectId: lastPage.id,
				reason: "harassment",
				text: "Reported before reaching it.",
			});
		await expect(report()).rejects.toMatchObject({ code: "not_found" });
		const notices = await db
			.select({ snapshot: socialNotice.targetSnapshot })
			.from(socialNotice)
			.where(eq(socialNotice.targetUserId, pia));
		expect(JSON.stringify(notices)).not.toContain("The last page");
	});

	test("a reported page comment is taken down as a text one is, and a book takedown closes the discussion", async () => {
		const { id: noticeId } = await createNotice(rosa, {
			targetType: "buddy_read_comment",
			targetUserId: pia,
			subjectId: commentId,
			reason: "harassment",
			text: "This page comment insults me.",
		});
		await decideNotice({ noticeId, adminId: "admin", action: "remove_comment" }, { ban });
		const [removed] = pageComments(await asRosa());
		expect(removed).toMatchObject({ removed: true, body: null });
		await db.insert(socialTakedown).values({
			scope: "origin",
			userId: pia,
			bookId: "pg000001",
			originUserId: pia,
			originBookId: "pg000001",
		});
		await expect(asRosa()).rejects.toMatchObject({ code: "unavailable" });
	});
});
