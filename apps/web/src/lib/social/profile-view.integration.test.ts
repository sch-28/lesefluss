// @vitest-environment node
//
// Profile view resolver against a real Postgres database. Skipped when
// DATABASE_URL is unset.
import { randomUUID } from "node:crypto";
import { PROFILE_STAT_KEYS } from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	socialBlock,
	socialFriendRequest,
	socialFriendship,
	socialHandle,
	socialProfile,
	syncBooks,
	syncReadingSessions,
	syncSeries,
} from "~/db/schema";
import { Route as CoverImageRoute } from "~/routes/api/social/cover-image/$token";
import { signCoverToken, verifyCoverToken } from "./cover-token";
import { listFeed } from "./feed";
import { listRelationships } from "./friends";
import { claimHandle } from "./handle";
import { getOwnProfile, updateOwnProfile } from "./profile";
import { ownerWordsRead } from "./profile-stats";
import { mayViewCover, resolveProfileView } from "./profile-view";

type CoverHandler = (ctx: { request: Request; params: { token: string } }) => Promise<Response>;
const coverImage = (
	CoverImageRoute.options.server as unknown as {
		handlers: { GET: CoverHandler };
	}
).handlers.GET;

const hasDb = Boolean(process.env.DATABASE_URL);
const DAY_MS = 86_400_000;

/** Rows read past the start had a real sitting there, which is what puts them on Reading. */
function sat<T extends { wordPosition: number; updatedAt: Date }>(rows: T[]) {
	return rows.map((r) => ({ ...r, firstSittingAt: r.wordPosition > 0 ? r.updatedAt : null }));
}

async function expectNotFound(promise: Promise<unknown>) {
	await expect(promise).rejects.toMatchObject({ code: "not_found" });
}

describe.skipIf(!hasDb)("profile view (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-pv-o-${run}`;
	const friend = `test-pv-f-${run}`;
	const stranger = `test-pv-s-${run}`;
	const noHandle = `test-pv-n-${run}`;
	const mutual = `test-pv-m-${run}`;
	const all = [owner, friend, stranger, noHandle, mutual];
	const now = new Date("2026-06-15T12:00:00Z");

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		await claimHandle(owner, `owner_${run}`, "Owner");
		await claimHandle(friend, `friend_${run}`, "Friend");
		await claimHandle(stranger, `stranger_${run}`, "Stranger");
		const [low, high] = owner < friend ? [owner, friend] : [friend, owner];
		await db.insert(socialFriendship).values({ userLow: low, userHigh: high, acceptedAt: now });
		await updateOwnProfile(owner, { bio: "Reads at night", visibility: "friends" });

		const t = (ms: number) => new Date(now.getTime() - ms);
		await db.insert(syncBooks).values(
			sat([
				// currently reading, uploaded cover
				{
					userId: owner,
					bookId: "aaaa0001",
					originUserId: owner,
					originBookId: "aaaa0001",
					title: "Reading One",
					author: "A",
					wordCount: 1000,
					wordPosition: 400,
					coverImage: "data:image/png;base64,AAAA",
					updatedAt: now,
					review: "secret review",
					tags: '["private"]',
				},
				// finished this year, catalog cover
				{
					userId: owner,
					bookId: "aaaa0002",
					originUserId: owner,
					originBookId: "aaaa0002",
					title: "Done",
					author: "B",
					wordCount: 1000,
					wordPosition: 990,
					finishedAt: t(10 * DAY_MS),
					rating: 7,
					catalogId: "gutenberg:1342",
					updatedAt: now,
				},
				// finished last year
				{
					userId: owner,
					bookId: "aaaa0003",
					originUserId: owner,
					originBookId: "aaaa0003",
					title: "Old",
					author: "C",
					wordCount: 1000,
					wordPosition: 1000,
					finishedAt: new Date("2025-03-01T00:00:00Z"),
					status: "finished",
					updatedAt: now,
				},
				// hidden from profile
				{
					userId: owner,
					bookId: "aaaa0004",
					originUserId: owner,
					originBookId: "aaaa0004",
					title: "Hidden",
					author: "D",
					wordCount: 1000,
					wordPosition: 500,
					hideFromProfile: true,
					updatedAt: now,
				},
				// article
				{
					userId: owner,
					bookId: "aaaa0005",
					originUserId: owner,
					originBookId: "aaaa0005",
					title: "Article",
					author: null,
					wordCount: 500,
					wordPosition: 250,
					source: "url",
					sourceUrl: "https://x.test/a",
					updatedAt: now,
				},
				// deleted
				{
					userId: owner,
					bookId: "aaaa0006",
					originUserId: owner,
					originBookId: "aaaa0006",
					title: "Gone",
					author: null,
					wordCount: 100,
					wordPosition: 50,
					deleted: true,
					updatedAt: now,
				},
				// want (untouched)
				{
					userId: owner,
					bookId: "aaaa0007",
					originUserId: owner,
					originBookId: "aaaa0007",
					title: "Later",
					author: null,
					wordCount: 100,
					wordPosition: 0,
					updatedAt: now,
				},
				// serial chapters
				{
					userId: owner,
					bookId: "aaaa0008",
					originUserId: owner,
					originBookId: "aaaa0008",
					title: "Ch 1",
					author: null,
					wordCount: 100,
					wordPosition: 100,
					seriesId: "5e51e501",
					chapterIndex: 0,
					updatedAt: now,
				},
				{
					userId: owner,
					bookId: "aaaa0009",
					originUserId: owner,
					originBookId: "aaaa0009",
					title: "Ch 2",
					author: null,
					wordCount: 100,
					wordPosition: 30,
					seriesId: "5e51e501",
					chapterIndex: 1,
					updatedAt: now,
				},
			]),
		);
		await db.insert(syncSeries).values({
			userId: owner,
			seriesId: "5e51e501",
			title: "The Serial",
			author: "S",
			sourceUrl: "https://s.test",
			tocUrl: "https://s.test/toc",
			provider: "royalroad",
			coverImage: "data:image/jpeg;base64,BBBB",
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(syncReadingSessions).values([
			{
				userId: owner,
				sessionId: "s1",
				bookId: "aaaa0001",
				mode: "scroll",
				startedAt: t(DAY_MS),
				endedAt: t(DAY_MS - 600_000),
				durationMs: 600_000,
				wordsRead: 3000,
				startWord: 0,
				endWord: 3000,
				updatedAt: now,
			},
			// hidden book's session must not count
			{
				userId: owner,
				sessionId: "s2",
				bookId: "aaaa0004",
				mode: "scroll",
				startedAt: t(DAY_MS),
				endedAt: t(DAY_MS - 600_000),
				durationMs: 600_000,
				wordsRead: 9000,
				startWord: 0,
				endWord: 9000,
				updatedAt: now,
			},
			// position jump under a minute: counts for neither time nor speed
			{
				userId: owner,
				sessionId: "s3",
				bookId: "aaaa0002",
				mode: "scroll",
				startedAt: t(DAY_MS),
				endedAt: t(DAY_MS - 27_000),
				durationMs: 27_000,
				wordsRead: 22_488,
				startWord: 0,
				endWord: 22_488,
				updatedAt: now,
			},
			// deleted on a device: counts for nothing
			{
				userId: owner,
				sessionId: "s4",
				bookId: "aaaa0001",
				mode: "scroll",
				startedAt: t(3 * DAY_MS),
				endedAt: t(3 * DAY_MS - 3_600_000),
				durationMs: 3_600_000,
				wordsRead: 50_000,
				startWord: 0,
				endWord: 50_000,
				deleted: true,
				updatedAt: now,
			},
		]);
	});

	afterAll(async () => {
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncSeries).where(inArray(syncSeries.userId, all));
		await db.delete(syncReadingSessions).where(inArray(syncReadingSessions.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("a friend of a friends-visible profile sees header, bio, count and every section", async () => {
		const view = await resolveProfileView(friend, owner, { now });
		expect(view.header).toMatchObject({
			identity: { userId: owner, handle: `owner_${run}`, name: "Owner" },
			relation: "friend",
			friendsSince: now.getTime(),
		});
		expect(view.bio).toBe("Reads at night");
		expect(view.friendCount).toBe(1);

		const reading = view.sections.currentlyReading ?? [];
		expect(reading.map((b) => b.title).sort()).toEqual(["Reading One", "The Serial"]);
		const one = reading.find((b) => b.title === "Reading One");
		expect(one).toMatchObject({ progressPercent: 40 });
		expect(one?.cover?.kind).toBe("url");
		const serial = reading.find((b) => b.title === "The Serial");
		expect(serial).toMatchObject({ key: "5e51e501", author: "S", progressPercent: 65 });
		expect(serial?.cover?.kind).toBe("url");

		const finished = view.sections.finished ?? [];
		expect(finished.map((b) => b.title)).toEqual(["Done", "Old"]);
		expect(finished[0]).toMatchObject({
			rating: 7,
			finishedOn: "2026-06-05",
			cover: { kind: "catalog", catalogId: "gutenberg:1342" },
		});

		// Friends get the owner's selection only, by default books and words this year.
		expect(view.sections.stats).toBeUndefined();
		expect(view.sections.selectedStats).toEqual({
			period: "year",
			booksFinished: 1,
			// s1 only: hidden s2, deleted s4 and s3, under a minute, count nothing.
			wordsRead: 3000,
		});
		const self = await resolveProfileView(owner, owner, { now });
		expect(self.sections.stats).toEqual({
			booksFinishedThisYear: 1,
			// s1 only, the same number friends see
			wordsRead: 3000,
			// s3, under a minute, adds no time
			readingTimeMs: 600_000,
			readingSpeedWpm: 300,
			speeds: { reading: 300 },
			// Read yesterday only: the streak is still current until today ends.
			currentStreakDays: 1,
			longestStreakDays: 1,
		});

		const json = JSON.stringify(view);
		for (const leak of [
			"secret review",
			"private",
			"email",
			"example.test",
			"Hidden",
			"Article",
			"Gone",
			"Later",
		]) {
			expect(json).not.toContain(leak);
		}
		expect(json).not.toContain("base64");
	});

	test("the account page's words come from sittings and count a hidden book too", async () => {
		// s1 and hidden s2; the deleted s4 and s3, under a minute, count nothing.
		expect(await ownerWordsRead(db, owner, [])).toBe(12_000);
	});

	test("milestones count visible books only and reach friends without the owner's totals", async () => {
		const self = await resolveProfileView(owner, owner, { now });
		const words = self.sections.milestones?.next.find((m) => m.kind === "words");
		// s1 only: the hidden book's s2, the deleted s4 and s3, under a minute, earn nothing.
		expect(words?.current).toBe(3000);
		const books = self.sections.milestones?.reached.find((m) => m.kind === "books");
		expect(books?.threshold).toBe(1);
		const asFriend = await resolveProfileView(friend, owner, { now });
		expect(asFriend.sections.milestones?.next).toEqual([]);
		const reached = asFriend.sections.milestones?.reached ?? [];
		expect(reached.length).toBeGreaterThan(0);
		for (const m of reached) expect(new Date(m.reachedAt).getUTCHours()).toBe(12);
	});

	test("a sitting under a minute adds no streak day or reading time, as on the owner's own Stats", async () => {
		await db.insert(syncReadingSessions).values({
			userId: owner,
			sessionId: "s5",
			bookId: "aaaa0001",
			mode: "scroll",
			startedAt: new Date(now.getTime() - 2 * DAY_MS),
			endedAt: new Date(now.getTime() - 2 * DAY_MS + 30_000),
			durationMs: 30_000,
			wordsRead: 150,
			startWord: 0,
			endWord: 150,
			updatedAt: now,
		});
		try {
			const self = await resolveProfileView(owner, owner, { now });
			expect(self.sections.stats).toMatchObject({
				readingTimeMs: 600_000,
				currentStreakDays: 1,
				longestStreakDays: 1,
			});
			expect(self.sections.milestones?.next.find((m) => m.kind === "streak")?.current).toBe(1);
		} finally {
			await db
				.delete(syncReadingSessions)
				.where(and(eq(syncReadingSessions.userId, owner), eq(syncReadingSessions.sessionId, "s5")));
		}
	});

	test("a friend's profile lists the friends both share, one's own lists none", async () => {
		await claimHandle(mutual, `mutual_${run}`, "Mutual");
		const pair = (a: string, b: string) => (a < b ? [a, b] : [b, a]);
		// stranger is only the owner's friend, noHandle is shared but not socially visible: both stay out.
		const links = [
			pair(mutual, owner),
			pair(mutual, friend),
			pair(stranger, owner),
			pair(noHandle, owner),
			pair(noHandle, friend),
		];
		await db
			.insert(socialFriendship)
			.values(links.map(([userLow, userHigh]) => ({ userLow, userHigh, acceptedAt: now })));
		try {
			const view = await resolveProfileView(friend, owner, { now });
			expect(view.mutualFriends?.map((f) => f.userId)).toEqual([mutual]);
			expect(view.friendCount).toBeGreaterThan(1);
			const own = await resolveProfileView(owner, owner, { now });
			expect(own.mutualFriends).toBeUndefined();
		} finally {
			for (const [userLow, userHigh] of links) {
				await db
					.delete(socialFriendship)
					.where(
						and(eq(socialFriendship.userLow, userLow), eq(socialFriendship.userHigh, userHigh)),
					);
			}
		}
	});

	test("a private profile shows a friend the header only", async () => {
		await updateOwnProfile(owner, { visibility: "private" });
		const view = await resolveProfileView(friend, owner, { now });
		expect(view.header.relation).toBe("friend");
		expect(view.bio).toBeUndefined();
		expect(view.friendCount).toBeUndefined();
		expect(view.mutualFriends).toBeUndefined();
		expect(view.sections).toEqual({});
		await updateOwnProfile(owner, { visibility: "friends" });
	});

	test("section toggles hide sections for friends but not for the owner", async () => {
		const shown = await resolveProfileView(friend, owner, { now });
		expect(shown.sections.milestones).toBeDefined();
		await updateOwnProfile(owner, { showStats: false, showFinished: false, showMilestones: false });
		const asFriend = await resolveProfileView(friend, owner, { now });
		expect(asFriend.sections.stats).toBeUndefined();
		expect(asFriend.sections.selectedStats).toBeUndefined();
		expect(asFriend.sections.milestones).toBeUndefined();
		expect(asFriend.sections.finished).toBeUndefined();
		expect(asFriend.sections.currentlyReading).toBeDefined();
		const self = await resolveProfileView(owner, owner, { now });
		expect(self.header.relation).toBe("self");
		expect(self.sections.stats).toBeDefined();
		expect(self.sections.finished).toBeDefined();
		expect(self.sections.milestones).toBeDefined();
		// The preview honours the toggles exactly like a friend does. Cover URLs
		// are signed per viewer, so they are compared by kind only.
		const preview = await resolveProfileView(owner, owner, { now, asFriend: true });
		expect(preview.header.relation).toBe("friend");
		const withoutCoverUrls = (sections: unknown) =>
			JSON.parse(JSON.stringify(sections, (key, value) => (key === "url" ? "signed" : value)));
		expect(withoutCoverUrls(preview.sections)).toEqual(withoutCoverUrls(asFriend.sections));
		await updateOwnProfile(owner, { showStats: true, showFinished: true, showMilestones: true });
	});

	test("reading stats off hides the milestones from friends, with their own toggle still on", async () => {
		await updateOwnProfile(owner, { showStats: false, showMilestones: true });
		const asFriend = await resolveProfileView(friend, owner, { now });
		expect(asFriend.sections.stats).toBeUndefined();
		expect(asFriend.sections.milestones).toBeUndefined();
		const self = await resolveProfileView(owner, owner, { now });
		expect(self.sections.milestones).toBeDefined();
		await updateOwnProfile(owner, { showStats: true });
	});

	test("friends get only the selected stats, for the selected period", async () => {
		await updateOwnProfile(owner, {
			profileStats: ["currentStreak", "readingTime", "readingTime"],
			profileStatsPeriod: "all",
		});
		try {
			expect(await getOwnProfile(owner)).toMatchObject({
				profileStats: ["readingTime", "currentStreak"],
				profileStatsPeriod: "all",
			});
			const view = await resolveProfileView(friend, owner, { now });
			expect(view.sections.selectedStats).toEqual({
				period: "all",
				readingTimeMs: 600_000,
				currentStreakDays: 1,
			});
			expect(view.sections.stats).toBeUndefined();

			await updateOwnProfile(owner, {
				profileStats: ["booksFinished", "wordsRead", "readingSpeed"],
			});
			const all = await resolveProfileView(friend, owner, { now });
			expect(all.sections.selectedStats).toEqual({
				period: "all",
				// "Done" this year and "Old" last year; serial chapters are not books.
				booksFinished: 2,
				wordsRead: 3000,
				readingSpeedWpm: 300,
				speeds: { reading: 300 },
			});
		} finally {
			await updateOwnProfile(owner, {
				profileStats: ["booksFinished", "wordsRead"],
				profileStatsPeriod: "year",
			});
		}
	});

	test("selecting no stat hides stats and milestones from friends, never from the owner", async () => {
		await updateOwnProfile(owner, { profileStats: [] });
		try {
			expect((await getOwnProfile(owner))?.profileStats).toEqual([]);
			const asFriend = await resolveProfileView(friend, owner, { now });
			expect(asFriend.sections.selectedStats).toBeUndefined();
			expect(asFriend.sections.milestones).toBeUndefined();
			const preview = await resolveProfileView(owner, owner, { now, asFriend: true });
			expect(preview.sections.selectedStats).toBeUndefined();
			expect(preview.sections.milestones).toBeUndefined();
			const self = await resolveProfileView(owner, owner, { now });
			expect(self.sections.stats).toBeDefined();
			expect(self.sections.milestones).toBeDefined();
			expect(self.sections.selectedStats).toEqual({ period: "year" });
		} finally {
			await updateOwnProfile(owner, { profileStats: ["booksFinished", "wordsRead"] });
		}
	});

	test("an owner who never chose gets the default selection", async () => {
		await db
			.update(socialProfile)
			.set({ profileStats: null, profileStatsPeriod: null })
			.where(eq(socialProfile.userId, owner));
		expect(await getOwnProfile(owner)).toMatchObject({
			profileStats: ["booksFinished", "wordsRead"],
			profileStatsPeriod: "year",
		});
	});

	test("strangers, blocks, banned or handle-less owners and unknown users are all not found", async () => {
		await expectNotFound(resolveProfileView(stranger, owner, { now }));
		await expectNotFound(resolveProfileView(friend, "nobody", { now }));
		await expectNotFound(resolveProfileView(friend, noHandle, { now }));
		await expectNotFound(resolveProfileView(noHandle, owner, { now }));
		await db.insert(socialBlock).values({ blockerId: owner, blockedId: friend });
		await db
			.delete(socialFriendship)
			.where(eq(socialFriendship.userLow, owner < friend ? owner : friend));
		await expectNotFound(resolveProfileView(friend, owner, { now }));
		await db.delete(socialBlock).where(eq(socialBlock.blockerId, owner));
		const [low, high] = owner < friend ? [owner, friend] : [friend, owner];
		await db.insert(socialFriendship).values({ userLow: low, userHigh: high, acceptedAt: now });
		await db.update(user).set({ banned: true }).where(eq(user.id, owner));
		await expectNotFound(resolveProfileView(friend, owner, { now }));
		await db.update(user).set({ banned: false }).where(eq(user.id, owner));
	});

	test("without synced sessions time and speed are absent, not zero", async () => {
		await updateOwnProfile(owner, { visibility: "friends", showStats: true, showFinished: true });
		await db.delete(syncReadingSessions).where(eq(syncReadingSessions.userId, owner));
		const self = await resolveProfileView(owner, owner, { now });
		expect(self.sections.stats).toMatchObject({
			readingTimeMs: null,
			readingSpeedWpm: null,
			speeds: {},
			currentStreakDays: null,
			longestStreakDays: null,
		});
		await updateOwnProfile(owner, { profileStats: [...PROFILE_STAT_KEYS] });
		try {
			const thisYear = await resolveProfileView(friend, owner, { now });
			// Without sessions a year has no word count at all.
			expect(thisYear.sections.selectedStats).toEqual({ period: "year", booksFinished: 1 });
			await updateOwnProfile(owner, { profileStatsPeriod: "all" });
			const allTime = await resolveProfileView(friend, owner, { now });
			// All time falls back to book positions, like the full stats.
			expect(allTime.sections.selectedStats).toEqual({
				period: "all",
				booksFinished: 2,
				wordsRead: 2770,
			});
		} finally {
			await updateOwnProfile(owner, {
				profileStats: ["booksFinished", "wordsRead"],
				profileStatsPeriod: "year",
			});
		}
	});

	test("the year boundary follows the owner's time zone", async () => {
		// 11:00 UTC on New Year's Eve is already 01:00 on 1 January in Kiritimati (UTC+14).
		const now = new Date("2026-01-02T00:00:00Z");
		await db
			.update(syncBooks)
			.set({ finishedAt: new Date("2025-12-31T11:00:00Z") })
			.where(eq(syncBooks.bookId, "aaaa0002"));
		await updateOwnProfile(owner, { visibility: "friends", showStats: true, showFinished: true });

		const withoutZone = await resolveProfileView(friend, owner, { now });
		expect(withoutZone.sections.selectedStats?.booksFinished).toBe(0);
		const viewerFallback = await resolveProfileView(friend, owner, {
			now,
			fallbackTimeZone: "Pacific/Kiritimati",
		});
		expect(viewerFallback.sections.selectedStats?.booksFinished).toBe(1);

		await updateOwnProfile(owner, { timeZone: "Pacific/Kiritimati" });
		const view = await resolveProfileView(friend, owner, {
			now,
			fallbackTimeZone: "Pacific/Pago_Pago",
		});
		expect(view.sections.selectedStats?.booksFinished).toBe(1);
		const self = await resolveProfileView(owner, owner, { now });
		expect(self.sections.stats?.booksFinishedThisYear).toBe(1);
		expect(view.sections.finished?.find((b) => b.key === "aaaa0002")?.finishedOn).toBe(
			"2026-01-01",
		);
	});

	test("the owner's time zone is validated, readable by the owner and shown to nobody else", async () => {
		await expect(updateOwnProfile(owner, { timeZone: "Mars/Olympus" })).rejects.toMatchObject({
			code: "invalid",
		});
		await updateOwnProfile(owner, { timeZone: "Pacific/Kiritimati" });
		expect((await getOwnProfile(owner))?.timeZone).toBe("Pacific/Kiritimati");

		const seenByFriend = JSON.stringify([
			await resolveProfileView(friend, owner),
			await listRelationships(friend),
			await listFeed(friend),
		]);
		expect(seenByFriend).not.toContain("Kiritimati");
	});

	test("a book finished on New Year's Eve in UTC counts for the next year in Auckland", async () => {
		const now = new Date("2027-01-05T00:00:00Z");
		// 20:00 UTC on 31 December is 09:00 on 1 January in Auckland (UTC+13).
		await db
			.update(syncBooks)
			.set({ finishedAt: new Date("2026-12-31T20:00:00Z") })
			.where(eq(syncBooks.bookId, "aaaa0002"));
		await updateOwnProfile(owner, { timeZone: "Pacific/Auckland" });
		const auckland = await resolveProfileView(friend, owner, { now });
		expect(auckland.sections.selectedStats?.booksFinished).toBe(1);
		await updateOwnProfile(owner, { timeZone: "UTC" });
		const utc = await resolveProfileView(friend, owner, { now });
		expect(utc.sections.selectedStats?.booksFinished).toBe(0);
		expect(JSON.stringify(auckland)).not.toContain("Auckland");
	});

	test("cover tokens are viewer-bound and friendship-checked at serve time", async () => {
		const token = signCoverToken({ kind: "book", ownerId: owner, id: "aaaa0001" }, friend);
		const verified = verifyCoverToken(token);
		expect(verified).toMatchObject({
			kind: "book",
			ownerId: owner,
			id: "aaaa0001",
			viewerId: friend,
		});
		expect(verifyCoverToken(`${token}x`)).toBeNull();
		expect(verifyCoverToken(token, Date.now() + 2 * 60 * 60_000)).toBeNull();
		expect(await mayViewCover(friend, { kind: "book", ownerId: owner, id: "aaaa0001" })).toBe(true);
		expect(await mayViewCover(stranger, { kind: "book", ownerId: owner, id: "aaaa0001" })).toBe(
			false,
		);
		expect(await mayViewCover(owner, { kind: "book", ownerId: owner, id: "aaaa0001" })).toBe(true);
		await db.update(user).set({ banned: true }).where(eq(user.id, friend));
		expect(await mayViewCover(friend, { kind: "book", ownerId: owner, id: "aaaa0001" })).toBe(
			false,
		);
		await db.update(user).set({ banned: false }).where(eq(user.id, friend));
	});

	test("a friend's cover image serves the picked cover, and the book's own once it is reset (LESE-412.3)", async () => {
		const book = and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, "aaaa0001"));
		const serve = () =>
			coverImage({
				request: new Request("https://lesefluss.test/api/social/cover-image/t"),
				params: { token: signCoverToken({ kind: "book", ownerId: owner, id: "aaaa0001" }, friend) },
			});
		await db.update(syncBooks).set({ customCover: "data:image/jpeg;base64,/9j/" }).where(book);
		const picked = await serve();
		expect(picked.headers.get("Content-Type")).toBe("image/jpeg");
		expect(Buffer.from(await picked.arrayBuffer()).toString("base64")).toBe("/9j/");
		await db.update(syncBooks).set({ customCover: null }).where(book);
		const own = await serve();
		expect(own.headers.get("Content-Type")).toBe("image/png");
	});
});

describe.skipIf(!hasDb)("friends' now reading (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const viewer = `test-nr-v-${run}`;
	const reader = `test-nr-r-${run}`;
	const hidesReading = `test-nr-h-${run}`;
	const privateProfile = `test-nr-p-${run}`;
	const noBooks = `test-nr-n-${run}`;
	const onlyFinished = `test-nr-f-${run}`;
	const requester = `test-nr-q-${run}`;
	const friends = [reader, hidesReading, privateProfile, noBooks, onlyFinished];
	const all = [viewer, ...friends, requester];
	const now = new Date("2026-06-15T12:00:00Z");

	const book = (userId: string, bookId: string, wordPosition: number, updatedAt: Date) => ({
		userId,
		bookId,
		originUserId: userId,
		originBookId: bookId,
		title: `Book ${bookId}`,
		author: null,
		wordCount: 1000,
		wordPosition,
		updatedAt,
		firstSittingAt: wordPosition > 0 ? updatedAt : null,
	});

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		for (const [i, id] of all.entries()) await claimHandle(id, `nr${i}_${run}`, `Person ${i}`);
		for (const id of [reader, hidesReading, noBooks, onlyFinished, requester]) {
			await updateOwnProfile(id, { visibility: "friends" });
		}
		await updateOwnProfile(hidesReading, { showCurrentlyReading: false });
		await db.insert(socialFriendship).values(
			friends.map((id) => {
				const [userLow, userHigh] = viewer < id ? [viewer, id] : [id, viewer];
				return { userLow, userHigh, acceptedAt: now };
			}),
		);
		await db.insert(socialFriendRequest).values({ requesterId: requester, addresseeId: viewer });

		const earlier = new Date(now.getTime() - DAY_MS);
		await db.insert(syncBooks).values([
			book(reader, "bbbb0001", 200, earlier),
			book(reader, "bbbb0002", 700, now),
			{
				...book(reader, "bbbb0008", 100, new Date(now.getTime() + 1000)),
				firstSittingAt: null,
			},
			{ ...book(reader, "bbbb0003", 1000, now), finishedAt: now },
			book(hidesReading, "bbbb0004", 300, now),
			book(privateProfile, "bbbb0005", 300, now),
			{ ...book(onlyFinished, "bbbb0006", 1000, now), finishedAt: now },
			book(requester, "bbbb0007", 300, now),
		]);
	});

	afterAll(async () => {
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("each friend carries their latest in-progress book only where their profile shows it", async () => {
		const { friends: listed } = await listRelationships(viewer);
		const nowReadingOf = (id: string) => listed.find((f) => f.userId === id)?.nowReading;

		expect(nowReadingOf(reader)).toMatchObject({
			key: "bbbb0002",
			title: "Book bbbb0002",
			progressPercent: 70,
		});
		expect(nowReadingOf(hidesReading)).toBeNull();
		expect(nowReadingOf(privateProfile)).toBeNull();
		expect(nowReadingOf(noBooks)).toBeNull();
		expect(nowReadingOf(onlyFinished)).toBeNull();
	});

	test("requests never carry reading data", async () => {
		const { incoming } = await listRelationships(viewer);
		expect(incoming.map((r) => r.userId)).toEqual([requester]);
		expect(JSON.stringify(incoming)).not.toContain("bbbb0007");
	});

	test("the profile's currently reading shelf lists the most recently read book first", async () => {
		const view = await resolveProfileView(viewer, reader, { now });
		expect(view.sections.currentlyReading?.map((b) => b.key)).toEqual(["bbbb0002", "bbbb0001"]);
	});
});
