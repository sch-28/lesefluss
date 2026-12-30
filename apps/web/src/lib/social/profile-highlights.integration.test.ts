// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { SyncBook, SyncHighlight, SyncPayload } from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	socialFeedEvent,
	socialHandle,
	socialNotice,
	socialNotification,
	socialProfileHighlight,
	socialRestriction,
	syncBooks,
	syncHighlights,
	syncSeries,
} from "~/db/schema";
import { purgeCloudData, purgeUserSyncData } from "~/lib/account-deletion";
import { sendMail } from "~/lib/mailer";
import { decideNotice } from "~/lib/moderation/decide";
import { createNotice, createWebNotice } from "~/lib/moderation/notices";
import { NOTICE_TARGETS } from "~/lib/moderation/targets";
import { Route as SyncRoute } from "~/routes/api/sync";
import { listFeed } from "./feed";
import { blockUser, createFriendship } from "./friends";
import { claimHandle } from "./handle";
import { updateOwnProfile } from "./profile";
import {
	listOwnHighlightShares,
	shareProfileHighlight,
	takeDownProfileHighlight,
	unshareProfileHighlight,
	visibleProfileHighlight,
} from "./profile-highlights";
import { resolveProfileView } from "./profile-view";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("profile shared highlights (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const names = ["ann", "ben", "cat", "dan", "eve", "fay"] as const;
	const id = Object.fromEntries(names.map((n) => [n, `test-phl-${n}-${run}`])) as Record<
		(typeof names)[number],
		string
	>;
	const all = Object.values(id);
	// ann shares; ben, cat and fay are her friends; dan is a stranger; eve has no handle.
	const { ann, ben, cat, dan, eve, fay } = id;
	const now = new Date();
	const admin = `test-phl-admin-${run}`;

	async function addBook(
		userId: string,
		bookId: string,
		patch: Partial<typeof syncBooks.$inferInsert> = {},
	) {
		await db.insert(syncBooks).values({
			userId,
			bookId,
			title: `Book ${bookId}`,
			author: "Author",
			content: "text",
			wordCount: 1000,
			wordPosition: 0,
			updatedAt: now,
			...patch,
			originUserId: userId,
			originBookId: bookId,
		});
	}

	async function addHighlight(
		userId: string,
		highlightId: string,
		bookId: string,
		patch: Partial<typeof syncHighlights.$inferInsert> = {},
	) {
		await db.insert(syncHighlights).values({
			userId,
			highlightId,
			bookId,
			startWord: 1,
			endWord: 5,
			text: `Quote ${highlightId}`,
			note: "my note",
			createdAt: now,
			updatedAt: now,
			...patch,
		});
	}

	const share = (userId: string, highlightId: string, includeNote = false, isSpoiler = false) =>
		shareProfileHighlight(userId, { highlightId, includeNote, isSpoiler }, now);

	async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
		try {
			await p;
			return undefined;
		} catch (err) {
			return (err as { code?: string }).code;
		}
	}

	const reportOf = (highlightId: string) => ({
		targetType: "profile_highlight" as const,
		targetUserId: ann,
		subjectId: highlightId,
		reason: "spam" as const,
		text: "This is spam spam spam",
	});

	const sectionOf = async (viewer: string) =>
		(await resolveProfileView(viewer, ann, { now })).sections.highlights;

	async function shareRows(userId = ann) {
		return db
			.select({ highlightId: socialProfileHighlight.highlightId })
			.from(socialProfileHighlight)
			.where(eq(socialProfileHighlight.userId, userId));
	}

	async function highlightEvents(userId = ann) {
		return db
			.select({ payload: socialFeedEvent.payload })
			.from(socialFeedEvent)
			.where(and(eq(socialFeedEvent.actorId, userId), eq(socialFeedEvent.type, "highlight")));
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(
				[...all, admin].map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })),
			);
		for (const n of ["ann", "ben", "cat", "dan", "fay"] as const)
			await claimHandle(id[n], `${n}_${run}`, n);
		for (const n of ["ben", "cat", "fay"] as const) {
			await db.transaction((tx) => createFriendship(tx, ann, id[n], now));
		}
	});

	beforeEach(async () => {
		await db.delete(socialProfileHighlight).where(inArray(socialProfileHighlight.userId, all));
		await db.delete(socialFeedEvent).where(inArray(socialFeedEvent.actorId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncSeries).where(inArray(syncSeries.userId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await updateOwnProfile(ann, {
			visibility: "friends",
			showHighlights: true,
			feedEnabled: true,
		});
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(socialNotice).where(inArray(socialNotice.targetUserId, all));
		await db
			.delete(socialNotice)
			.where(eq(socialNotice.notifierEmail, `phl-notifier-${run}@example.test`));
		await db.delete(socialProfileHighlight).where(inArray(socialProfileHighlight.userId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncSeries).where(inArray(syncSeries.userId, all));
		await db.delete(user).where(inArray(user.id, [...all, admin]));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("sharing records the share once, updates its options and lists it for the owner", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		const first = await share(ann, "h1");
		expect(first).toMatchObject({ highlightId: "h1", bookId: "book1", includeNote: false });
		const edited = await share(ann, "h1", true, true);
		expect(edited).toMatchObject({ includeNote: true, isSpoiler: true });
		expect(edited.createdAt).toBe(first.createdAt);
		expect(await listOwnHighlightShares(ann)).toHaveLength(1);
		// One event per share, not re-emitted on edit.
		expect(await highlightEvents()).toEqual([{ payload: { highlightId: "h1" } }]);
	});

	test("the server refuses what may not be shared", async () => {
		await addBook(ann, "book1");
		await addBook(ann, "article", { source: "url" });
		await addHighlight(ann, "none", "book1", { text: null });
		await addHighlight(ann, "markup", "book1", { text: "<p>   </p>" });
		await addHighlight(ann, "gone", "book1", { deleted: true });
		await addHighlight(ann, "web", "article");
		await addHighlight(ann, "long", "book1", { text: "x".repeat(301) });
		// Markup and runs of whitespace do not count toward the cap.
		await addHighlight(ann, "fits", "book1", { text: `<b>${"y".repeat(300)}</b>\n\n  ` });

		expect(await codeOf(share(ann, "missing"))).toBe("highlight_not_synced");
		expect(await codeOf(share(ann, "gone"))).toBe("highlight_not_synced");
		expect(await codeOf(share(ann, "none"))).toBe("highlight_no_text");
		expect(await codeOf(share(ann, "markup"))).toBe("highlight_no_text");
		expect(await codeOf(share(ann, "long"))).toBe("too_long");
		expect(await codeOf(share(ann, "web"))).toBe("not_shareable");
		expect(await codeOf(share(ann, "fits"))).toBeUndefined();

		await addBook(eve, "book1");
		await addHighlight(eve, "h1", "book1");
		expect(await codeOf(share(eve, "h1"))).toBe("handle_required");

		await db.insert(socialRestriction).values({
			userId: ann,
			kind: "sharing_suspended",
			until: null,
			reason: "test",
			createdBy: admin,
			createdAt: now,
		});
		await addHighlight(ann, "late", "book1");
		expect(await codeOf(share(ann, "late"))).toBe("suspended");
	});

	test("at most 20 shares per book; editing one at the cap still works", async () => {
		await addBook(ann, "book1");
		await addBook(ann, "book2");
		for (let i = 0; i < 21; i++) await addHighlight(ann, `c${i}`, "book1");
		await addHighlight(ann, "other", "book2");
		for (let i = 0; i < 20; i++) await share(ann, `c${i}`);
		expect(await codeOf(share(ann, "c20"))).toBe("book_limit");
		expect(await codeOf(share(ann, "c0", true))).toBeUndefined();
		expect(await codeOf(share(ann, "other"))).toBeUndefined();
		await unshareProfileHighlight(ann, "c0");
		expect(await codeOf(share(ann, "c20"))).toBeUndefined();
	});

	test("friends see shares where the owner's settings allow; others never do", async () => {
		expect(await sectionOf(ann)).toEqual([]);
		expect(await sectionOf(ben)).toBeUndefined();

		await addBook(ann, "book1", { title: "Moby-Dick", author: "Melville" });
		await addHighlight(ann, "h1", "book1", { text: "<i>Call me</i>   Ishmael." });
		await addHighlight(ann, "h2", "book1");
		await share(ann, "h1");
		await share(ann, "h2", true, true);

		const seen = await sectionOf(ben);
		expect(seen?.map((h) => h.highlightId).sort()).toEqual(["h1", "h2"]);
		expect(seen?.find((h) => h.highlightId === "h1")).toMatchObject({
			snippet: "Call me Ishmael.",
			note: null,
			isSpoiler: false,
			book: { title: "Moby-Dick", author: "Melville" },
		});
		expect(seen?.find((h) => h.highlightId === "h2")).toMatchObject({
			note: "my note",
			isSpoiler: true,
		});

		// A note edit shows live.
		await db
			.update(syncHighlights)
			.set({ note: "edited" })
			.where(and(eq(syncHighlights.userId, ann), eq(syncHighlights.highlightId, "h2")));
		expect((await sectionOf(cat))?.find((h) => h.highlightId === "h2")?.note).toBe("edited");

		await updateOwnProfile(ann, { showHighlights: false });
		expect(await sectionOf(ben)).toBeUndefined();
		expect(await sectionOf(ann)).toHaveLength(2);
		await updateOwnProfile(ann, { showHighlights: true, visibility: "private" });
		expect(await sectionOf(ben)).toBeUndefined();
		await updateOwnProfile(ann, { visibility: "friends" });

		await db
			.update(syncBooks)
			.set({ hideFromProfile: true })
			.where(and(eq(syncBooks.userId, ann), eq(syncBooks.bookId, "book1")));
		expect(await sectionOf(ben)).toBeUndefined();
		expect(await sectionOf(ann)).toEqual([]);
		await db
			.update(syncBooks)
			.set({ hideFromProfile: false })
			.where(and(eq(syncBooks.userId, ann), eq(syncBooks.bookId, "book1")));

		expect(await codeOf(resolveProfileView(dan, ann, { now }))).toBe("not_found");
		await db.update(user).set({ banned: true }).where(eq(user.id, ann));
		expect(await codeOf(resolveProfileView(ben, ann, { now }))).toBe("not_found");
		await db.update(user).set({ banned: false }).where(eq(user.id, ann));
	});

	test("a snippet that grew past the cap is cut at read time", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await db
			.update(syncHighlights)
			.set({ text: "z".repeat(400) })
			.where(and(eq(syncHighlights.userId, ann), eq(syncHighlights.highlightId, "h1")));
		const [shown] = (await sectionOf(ben)) ?? [];
		expect(shown?.snippet.length).toBe(300);
	});

	test("serial chapters are attributed to the series and chapter number", async () => {
		await db.insert(syncSeries).values({
			userId: ann,
			seriesId: "s1",
			title: "The Serial",
			author: "Serial Author",
			sourceUrl: "https://example.test/s",
			tocUrl: "https://example.test/s/toc",
			provider: "rss",
			createdAt: now,
			updatedAt: now,
		});
		await addBook(ann, "ch3", { seriesId: "s1", chapterIndex: 2, title: "Chapter title" });
		await addHighlight(ann, "h1", "ch3");
		await share(ann, "h1");
		expect((await sectionOf(ben))?.[0]?.book).toEqual({
			title: "The Serial · Ch. 3",
			author: "Serial Author",
		});
	});

	test("the feed carries highlight events only for clients that ask for them", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1", false, true);

		expect((await listFeed(ben, { now })).items).toEqual([]);
		const items = (await listFeed(ben, { now, includeHighlights: true })).items;
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			type: "highlight",
			book: { title: "Book book1" },
			highlight: { highlightId: "h1", snippet: "Quote h1", note: null, isSpoiler: true },
		});
		expect((await listFeed(dan, { now, includeHighlights: true })).items).toEqual([]);

		await updateOwnProfile(ann, { showHighlights: false });
		expect((await listFeed(ben, { now, includeHighlights: true })).items).toEqual([]);
		await updateOwnProfile(ann, { showHighlights: true });

		await unshareProfileHighlight(ann, "h1");
		expect(await highlightEvents()).toEqual([]);
		expect((await listFeed(ben, { now, includeHighlights: true })).items).toEqual([]);
	});

	test("the feed drops a highlight event whose share is taken down, even if the event row stays", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		expect((await listFeed(ben, { now, includeHighlights: true })).items).toHaveLength(1);
		await db
			.update(socialProfileHighlight)
			.set({ takenDownAt: now })
			.where(
				and(eq(socialProfileHighlight.userId, ann), eq(socialProfileHighlight.highlightId, "h1")),
			);
		expect(await highlightEvents()).toHaveLength(1);
		expect((await listFeed(ben, { now, includeHighlights: true })).items).toEqual([]);
	});

	test("no feed event while the feed or the section is off", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await updateOwnProfile(ann, { feedEnabled: false });
		await share(ann, "h1");
		expect(await highlightEvents()).toEqual([]);
		expect(await sectionOf(ben)).toHaveLength(1);
	});

	test("a block removes the friendship and with it every share", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await blockUser(cat, ann, now);
		expect(await codeOf(resolveProfileView(cat, ann, { now }))).toBe("not_found");
		expect((await listFeed(cat, { now, includeHighlights: true })).items).toEqual([]);
		// The owner blocking a friend works the same; other friends keep seeing the share.
		await blockUser(ann, fay, now);
		expect(await codeOf(resolveProfileView(fay, ann, { now }))).toBe("not_found");
		expect((await listFeed(fay, { now, includeHighlights: true })).items).toEqual([]);
		expect(await sectionOf(ben)).toHaveLength(1);
	});

	test("a sharing suspension hides earlier shares from friends, not from the owner", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await db.insert(socialRestriction).values({
			userId: ann,
			kind: "sharing_suspended",
			until: null,
			reason: "test",
			createdBy: admin,
			createdAt: now,
		});
		expect(await sectionOf(ben)).toBeUndefined();
		const feed = await listFeed(ben, { now, includeHighlights: true });
		expect(feed.items.filter((i) => i.highlight)).toEqual([]);
		expect(await sectionOf(ann)).toHaveLength(1);
	});

	test("a highlight moved to another book drops off the profile instead of dodging that book's cap", async () => {
		await addBook(ann, "book1");
		await addBook(ann, "book2");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await db
			.update(syncHighlights)
			.set({ bookId: "book2" })
			.where(and(eq(syncHighlights.userId, ann), eq(syncHighlights.highlightId, "h1")));
		expect(await sectionOf(ben)).toBeUndefined();
	});

	describe("removal through sync", () => {
		async function push(extra: Partial<SyncPayload>) {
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
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				}),
				context: { user: { id: ann } },
			});
			expect(res.ok, await res.clone().text()).toBe(true);
		}

		const syncBook = (overrides: Partial<SyncBook> = {}): SyncBook => ({
			bookId: "deadbeef",
			title: "A book",
			author: null,
			fileSize: 10,
			wordCount: 1000,
			wordPosition: 0,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 2_000,
			...overrides,
		});

		const syncHighlight = (overrides: Partial<SyncHighlight> = {}): SyncHighlight => ({
			highlightId: "h1",
			bookId: "deadbeef",
			startWord: 1,
			startCharInWord: 0,
			endWord: 5,
			endCharInWord: 0,
			color: "yellow",
			note: null,
			text: "Quote h1",
			deleted: false,
			createdAt: 1_000,
			updatedAt: 3_000,
			...overrides,
		});

		test("a highlight tombstone takes its share along, and a re-push does not revive it", async () => {
			await addBook(ann, "deadbeef", { updatedAt: new Date(1_000) });
			await addHighlight(ann, "h1", "deadbeef", { updatedAt: new Date(1_000) });
			await share(ann, "h1");
			await push({ highlights: [syncHighlight({ deleted: true })] });
			expect(await shareRows()).toEqual([]);
			expect(await highlightEvents()).toEqual([]);
			await push({ books: [syncBook()], highlights: [syncHighlight({ updatedAt: 9_000 })] });
			expect(await shareRows()).toEqual([]);
		});

		test("a deleted book takes its shares along", async () => {
			await addBook(ann, "deadbeef", { updatedAt: new Date(1_000) });
			await addHighlight(ann, "h1", "deadbeef");
			await share(ann, "h1");
			await push({ books: [syncBook({ deleted: true, updatedAt: 5_000 })] });
			expect(await shareRows()).toEqual([]);
		});
	});

	test("Clear cloud data removes every share and its events", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await db.transaction((tx) => purgeCloudData(tx, ann));
		expect(await shareRows()).toEqual([]);
		expect(await highlightEvents()).toEqual([]);
	});

	test("a takedown blocks a re-share even when the owner unshared before the decision", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await unshareProfileHighlight(ann, "h1");
		await db.transaction((tx) => takeDownProfileHighlight(tx, ann, "h1"));
		expect(await codeOf(share(ann, "h1"))).toBe("highlight_removed");
		expect(await listOwnHighlightShares(ann)).toEqual([]);
	});

	test("Clear cloud data keeps takedown markers, so a re-pushed highlight stays unshareable", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		await db.transaction((tx) => takeDownProfileHighlight(tx, ann, "h1"));
		await db.transaction((tx) => purgeCloudData(tx, ann));
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		expect(await codeOf(share(ann, "h1"))).toBe("highlight_removed");
	});

	test("account deletion removes takedown markers too", async () => {
		await db.transaction((tx) => takeDownProfileHighlight(tx, eve, "gone"));
		expect(await shareRows(eve)).toEqual([{ highlightId: "gone" }]);
		await db.transaction((tx) => purgeUserSyncData(tx, eve));
		expect(await shareRows(eve)).toEqual([]);
	});

	test("a friend can report a shared highlight; the takedown removes the share, not the highlight", async () => {
		await addBook(ann, "book1", { title: "Moby-Dick" });
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1", true);

		const report = reportOf("h1");
		expect(await codeOf(createNotice(dan, report))).toBe("not_found");
		const { id: noticeId } = await createNotice(ben, report);
		const [notice] = await db.select().from(socialNotice).where(eq(socialNotice.id, noticeId));
		expect(notice?.targetRef).toBe(`${ann}:h1`);
		expect(notice?.targetSnapshot).toMatchObject({
			title: "Moby-Dick",
			text: "Quote h1",
			note: "my note",
		});

		await db.insert(user).values({ id: `${admin}-x`, name: "x", email: `${admin}x@example.test` });
		const { statement } = await decideNotice(
			{ noticeId, adminId: admin, action: "remove_highlight_share" },
			{ ban: { ban: vi.fn(async () => {}), unban: vi.fn(async () => {}) } },
		);
		await db.delete(user).where(eq(user.id, `${admin}-x`));
		expect(statement).toContain("shared on your profile");
		expect(await listOwnHighlightShares(ann)).toEqual([]);
		expect(await sectionOf(ben)).toBeUndefined();
		expect(await highlightEvents()).toEqual([]);
		const context = await NOTICE_TARGETS.profile_highlight.context(db, {
			targetRef: `${ann}:h1`,
			targetUserId: ann,
		});
		expect(context?.fields).toContainEqual({ label: "State", value: "removed" });
		// The takedown is remembered: neither a new share nor unshare-then-share brings it back.
		expect(await codeOf(share(ann, "h1"))).toBe("highlight_removed");
		await unshareProfileHighlight(ann, "h1");
		expect(await codeOf(share(ann, "h1"))).toBe("highlight_removed");
		const [kept] = await db
			.select({ deleted: syncHighlights.deleted })
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, ann), eq(syncHighlights.highlightId, "h1")));
		expect(kept?.deleted).toBe(false);
	});

	test("the single-highlight read applies the profile's ban and suspension rules", async () => {
		await addBook(ann, "book1");
		await addHighlight(ann, "h1", "book1");
		await share(ann, "h1");
		const read = (viewer: string) => visibleProfileHighlight(db, ann, "h1", viewer, now);
		expect(await read(ben)).toMatchObject({ highlightId: "h1", snippet: "Quote h1" });

		await db.update(user).set({ banned: true, banExpires: null }).where(eq(user.id, ann));
		try {
			expect(await read(ben)).toBeNull();
		} finally {
			await db.update(user).set({ banned: false }).where(eq(user.id, ann));
		}
		expect(await read(ben)).not.toBeNull();

		await db.insert(socialRestriction).values({
			userId: ann,
			kind: "sharing_suspended",
			until: null,
			reason: "test",
			createdBy: admin,
			createdAt: now,
		});
		expect(await read(ben)).toBeNull();
		expect(await codeOf(createNotice(ben, reportOf("h1")))).toBe("not_found");
	});

	describe("web notice form", () => {
		const webReport = (location: string) =>
			createWebNotice(
				{
					targetType: "profile_highlight",
					location,
					reason: "copyright",
					text: "This quote is far too long to be fair use.",
					name: "Notifier",
					email: `phl-notifier-${run}@example.test`,
					goodFaith: true,
				},
				now,
			);
		const noticeRow = async (noticeId: string) =>
			(await db.select().from(socialNotice).where(eq(socialNotice.id, noticeId)))[0];

		test("a handle and title resolve to the book's only share", async () => {
			await addBook(ann, "book1", { title: "Moby-Dick" });
			await addHighlight(ann, "h1", "book1", { text: "Call me Ishmael. Some years ago" });
			await share(ann, "h1");
			const row = await noticeRow((await webReport(`@ann_${run}, moby-dick`)).id);
			expect(row).toMatchObject({ targetUserId: ann, targetRef: `${ann}:h1` });
			expect(row?.targetSnapshot).toMatchObject({
				title: "Moby-Dick",
				text: "Call me Ishmael. Some years ago",
				note: null,
			});
		});

		test("with several shares in the book, the quote picks one; an ambiguous or unknown location stays as typed", async () => {
			await addBook(ann, "book1", { title: "Moby-Dick" });
			await addHighlight(ann, "h1", "book1", { text: "Call me Ishmael. Some years ago" });
			await addHighlight(ann, "h2", "book1", {
				text: "It is a way I have of driving off the spleen",
			});
			await addBook(ann, "book2", { title: "Hidden" });
			await addHighlight(ann, "h3", "book2", { text: "Call me Ishmael again, from a hidden book" });
			await share(ann, "h1");
			await share(ann, "h2");
			await share(ann, "h3");
			await db
				.update(syncBooks)
				.set({ hideFromProfile: true })
				.where(and(eq(syncBooks.userId, ann), eq(syncBooks.bookId, "book2")));

			const byQuote = await noticeRow(
				(await webReport(`@ann_${run}, Moby-Dick, \u201cdriving off the spleen\u201d`)).id,
			);
			expect(byQuote).toMatchObject({ targetUserId: ann, targetRef: `${ann}:h2` });
			const quoteOnly = await noticeRow((await webReport(`@ann_${run}\ncall me ishmael...`)).id);
			expect(quoteOnly).toMatchObject({ targetRef: `${ann}:h1` });

			for (const location of [
				`@ann_${run}, Moby-Dick`,
				`@ann_${run}, Moby-Dick, whale`,
				`@ann_${run}, Moby-Dick, spleen`,
				`@ann_${run}, Hidden`,
				`@nobody_${run}, Moby-Dick`,
			]) {
				const row = await noticeRow((await webReport(location)).id);
				expect(row, location).toMatchObject({ targetUserId: null, targetRef: location });
			}
		});

		test("a takedown from a web notice removes the share for good and sends the owner a statement of reasons", async () => {
			await addBook(ann, "book1", { title: "Moby-Dick" });
			await addHighlight(ann, "h1", "book1");
			await share(ann, "h1", true);
			const { id: noticeId } = await webReport(`@ann_${run}, Moby-Dick`);
			vi.mocked(sendMail).mockClear();

			const { statement } = await decideNotice(
				{ noticeId, adminId: admin, action: "remove_highlight_share", now },
				{ ban: { ban: vi.fn(async () => {}), unban: vi.fn(async () => {}) } },
			);
			expect(statement).toContain("shared on your profile");
			expect(await sectionOf(ben)).toBeUndefined();
			expect(await listOwnHighlightShares(ann)).toEqual([]);
			expect(await codeOf(share(ann, "h1"))).toBe("highlight_removed");
			const [kept] = await db
				.select({ deleted: syncHighlights.deleted })
				.from(syncHighlights)
				.where(and(eq(syncHighlights.userId, ann), eq(syncHighlights.highlightId, "h1")));
			expect(kept?.deleted).toBe(false);

			const statements = await db
				.select({ id: socialNotification.id })
				.from(socialNotification)
				.where(
					and(
						eq(socialNotification.recipientId, ann),
						eq(socialNotification.type, "statement_of_reasons"),
						eq(socialNotification.subjectId, noticeId),
					),
				);
			expect(statements).toHaveLength(1);
			const toOwner = vi
				.mocked(sendMail)
				.mock.calls.map((c) => c[0])
				.filter((m) => m.to === `${ann}@example.test`);
			expect(toOwner).toHaveLength(1);
		});
	});
});
