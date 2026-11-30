// @vitest-environment node
//
// LESE-268.4: buddy reads on page books against a real Postgres database, and
// who may read a synced original file. Skipped when DATABASE_URL is unset.
// The tests build on each other's state in file order; run the file, not single tests.
import { randomUUID } from "node:crypto";
import {
	ORIGINAL_PART_BYTES,
	type OriginalDownloadResponse,
	type SyncBook,
	type SyncPayload,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	buddyRead,
	buddyReadMember,
	socialBlock,
	socialHandle,
	socialNotification,
	socialRestriction,
	socialTakedown,
	syncBookCopy,
	syncBooks,
	syncOriginalFiles,
} from "~/db/schema";
import { suspendSharing } from "~/lib/moderation/restrictions";
import type { OriginalStore } from "~/lib/originals/original-store";
import { downloadOriginal, reserveOriginal } from "~/lib/originals/service";
import { Route as SyncRoute } from "~/routes/api/sync";
import {
	createBuddyRead,
	getBuddyRead,
	inviteToBuddyRead,
	leaveBuddyRead,
	respondToBuddyReadInvite,
	settleBuddyReads,
} from "./buddy-reads";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";
import { originalReadableByCopy } from "./page-book-copy";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const DAY_MS = 86_400_000;
const SHA = "c".repeat(64);
const OTHER_SHA = "d".repeat(64);
const PAGES = 10_000;
const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1,page-books:v1" };

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const store = {
	presignGet: (key: string) => `https://store.test/${key}`,
} as unknown as OriginalStore;

describe.skipIf(!hasDb)("page book buddy reads (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const names = ["pia", "quin", "rosa", "sven", "tom", "uma"] as const;
	const id = Object.fromEntries(names.map((n) => [n, `test-pbr-${n}-${run}`])) as Record<
		(typeof names)[number],
		string
	>;
	const all = Object.values(id);
	// Pia owns the comic; quin joins with a copy, rosa with her own file, sven is a stranger;
	// tom is a friend with no file; uma owns a comic whose file was never synced.
	const { pia, quin, rosa, sven, tom, uma } = id;
	const now = new Date();
	let readId = "";
	let quinBook = "";

	function pageRow(
		userId: string,
		bookId: string,
		extra: Partial<typeof syncBooks.$inferInsert>,
	): typeof syncBooks.$inferInsert {
		return {
			userId,
			bookId,
			originUserId: userId,
			originBookId: bookId,
			title: "Comic",
			author: null,
			content: null,
			wordCount: PAGES,
			wordPosition: 0,
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "rtl", coverAlone: true },
			updatedAt: new Date(now.getTime() - DAY_MS),
			...extra,
		};
	}
	async function setPosition(userId: string, bookId: string, wordPosition: number) {
		await db
			.update(syncBooks)
			.set({ wordPosition })
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		await settleBuddyReads(userId, [bookId]);
	}
	/** What the member's app stores on the last page shown, or Mark as (not) finished. */
	async function setFinished(userId: string, bookId: string, isFinished: boolean) {
		await db
			.update(syncBooks)
			.set({ finishedAt: isFinished ? new Date() : null })
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		await settleBuddyReads(userId, [bookId]);
	}
	async function member(userId: string) {
		const [row] = await db
			.select()
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, userId)));
		return row;
	}
	async function accept(userId: string, read = readId) {
		const invite = await db.query.buddyReadInvite.findFirst({
			where: (t, { and, eq }) =>
				and(eq(t.buddyReadId, read), eq(t.inviteeId, userId), eq(t.status, "pending")),
		});
		if (!invite) throw new Error(`no pending invite for ${userId}`);
		return respondToBuddyReadInvite(userId, invite.id, "accept");
	}
	async function download(userId: string, bookId: string) {
		const res = await downloadOriginal(store, userId, bookId);
		return {
			status: res.status,
			body: res.ok ? ((await res.json()) as OriginalDownloadResponse) : null,
		};
	}
	const readable = (userId: string, bookId: string) =>
		originalReadableByCopy(db, userId, bookId, new Date());

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })));
		for (const n of names) await claimHandle(id[n], `${n}_${run}`, n);
		for (const friend of [quin, rosa, tom]) {
			await db.transaction((tx) => createFriendship(tx, pia, friend, now));
		}
		await db.transaction((tx) => createFriendship(tx, uma, quin, now));
		await db.insert(syncBooks).values([
			pageRow(pia, "aa000001", {}),
			pageRow(rosa, "bb000001", {
				wordPosition: 9_000,
				finishedAt: new Date(now.getTime() - 60_000),
			}),
			pageRow(sven, "cc000001", {}),
			pageRow(uma, "dd000001", { sourceSha256: OTHER_SHA }),
		]);
		await db
			.insert(syncOriginalFiles)
			.values([
				{ userId: pia, sha256: SHA, bytes: 4096, state: "ready", objectKey: `orig/${pia}/${SHA}` },
			]);
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db.delete(socialTakedown).where(inArray(socialTakedown.userId, all));
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, all));
		await db.delete(syncOriginalFiles).where(inArray(syncOriginalFiles.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("a synced file is the owner's alone before any buddy read", async () => {
		expect((await download(pia, "aa000001")).body).toMatchObject({ sha256: SHA, bytes: 4096 });
		// The same file in a stranger's library never reaches the owner's upload.
		expect((await download(sven, "cc000001")).status).toBe(404);
		expect(await readable(sven, "cc000001")).toBeNull();
	});

	test("a friend joins a page book's read with a copy that reads the owner's file", async () => {
		({ buddyReadId: readId } = await createBuddyRead(pia, {
			bookId: "aa000001",
			inviteeIds: [quin, rosa],
		}));
		const joined = await accept(quin);
		expect(joined.bookId).not.toBeNull();
		quinBook = joined.bookId ?? "";
		const [copy] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, quin), eq(syncBooks.bookId, quinBook)));
		expect(copy).toMatchObject({
			originUserId: pia,
			originBookId: "aa000001",
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "rtl", coverAlone: true },
			wordCount: PAGES,
			wordPosition: 0,
			content: null,
		});
		expect(await db.select().from(syncBookCopy).where(eq(syncBookCopy.userId, quin))).toMatchObject(
			[{ bookId: quinBook, via: "buddy_read" }],
		);
		expect((await download(quin, quinBook)).body).toMatchObject({
			url: `https://store.test/orig/${pia}/${SHA}`,
			sha256: SHA,
		});
	});

	test("a friend with the same file joins with her own book, no copy", async () => {
		const joined = await accept(rosa);
		expect(joined.bookId).toBe("bb000001");
		expect(await db.select().from(syncBookCopy).where(eq(syncBookCopy.userId, rosa))).toEqual([]);
		// Her own book is no copy: she reads her own synced file, never pia's.
		expect((await download(rosa, "bb000001")).status).toBe(404);
	});

	test("members see each other's page progress, decoded from page and spot", async () => {
		await setPosition(quin, quinBook, 4_500);
		const detail = await getBuddyRead(pia, readId);
		const percent = Object.fromEntries(
			detail.participants.map((p) => [p.identity.userId, p.percent]),
		);
		expect(percent).toMatchObject({ [pia]: 0, [quin]: 45, [rosa]: 100 });
		const ofQuin = detail.participants.find((p) => p.identity.userId === quin);
		expect(ofQuin).toMatchObject({ wordPosition: 4_500, wordCount: PAGES });
		expect(detail.approximate).toBe(false);
	});

	test("the last page shown finishes a member; one who joined with the comic finished re-reads it to the last page", async () => {
		// The place alone finishes nothing on the server: the member's app stores the finish.
		await setPosition(quin, quinBook, PAGES - 1_000);
		expect((await member(quin))?.finishedAt).toBeNull();
		await setFinished(quin, quinBook, true);
		expect((await member(quin))?.finishedAt).not.toBeNull();
		expect(
			(await getBuddyRead(pia, readId)).participants.find((p) => p.identity.userId === quin)
				?.percent,
		).toBe(100);

		// Rosa joined with the comic already finished: her old finish never counts for the read,
		// paging back and reading to the last page again does, and she never unmarks it.
		expect((await member(rosa))?.finishedAt).toBeNull();
		await setPosition(rosa, "bb000001", 9_000);
		expect((await member(rosa))?.finishedAt).toBeNull();
		await setPosition(rosa, "bb000001", 3_000);
		expect((await member(rosa))?.finishedAt).toBeNull();
		await setPosition(rosa, "bb000001", 9_000);
		expect((await member(rosa))?.finishedAt).not.toBeNull();

		await setPosition(pia, "aa000001", 8_999);
		expect((await member(pia))?.finishedAt).toBeNull();
	});

	describe("a merge on the member's device", () => {
		const KEEP = "bb000002";

		async function push(books: Partial<SyncBook>[]) {
			const payload = {
				books,
				settings: null,
				highlights: [],
				glossaryEntries: [],
				series: [],
				readingSessions: [],
			} as unknown as SyncPayload;
			const res = await syncHandlers.POST({
				request: new Request("https://lesefluss.test/api/sync", {
					method: "POST",
					headers: { "Content-Type": "application/json", ...APP },
					body: JSON.stringify(payload),
				}),
				context: { user: { id: rosa } },
			});
			expect([res.ok, res.ok ? "" : await res.text()]).toEqual([true, ""]);
		}
		const entry = (bookId: string, extra: Partial<SyncBook> = {}): Partial<SyncBook> => ({
			bookId,
			title: "Comic",
			author: null,
			fileSize: 0,
			wordCount: PAGES,
			wordPosition: 2_000,
			content: "",
			chapterStatus: "fetched",
			deleted: false,
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "cbz",
			pageOptions: { direction: "rtl", coverAlone: true },
			pageOptionsUpdatedAt: 1_000,
			updatedAt: now.getTime(),
			metadataUpdatedAt: 1_000,
			...extra,
		});

		test("keeps the member in the read on the kept book", async () => {
			expect(await member(rosa)).toMatchObject({ bookId: "bb000001", state: "active" });
			await push([entry(KEEP)]);
			await push([
				entry("bb000001", { deleted: true, mergedInto: KEEP, updatedAt: now.getTime() + 1 }),
			]);
			expect(await member(rosa)).toMatchObject({ bookId: KEEP, state: "active" });
		});

		test("a plain delete still ends the membership", async () => {
			await push([entry(KEEP, { deleted: true, updatedAt: now.getTime() + 2 })]);
			await getBuddyRead(pia, readId);
			expect(await member(rosa)).toMatchObject({ bookId: KEEP, state: "left" });
		});
	});
	test("the owner's own merge keeps the copy reading the file she kept", async () => {
		const origin = and(eq(syncBooks.userId, pia), eq(syncBooks.bookId, "aa000001"));
		try {
			await db.insert(syncBooks).values(pageRow(pia, "aa000002", {}));
			await db.update(syncBooks).set({ deleted: true, mergedInto: "aa000002" }).where(origin);
			expect((await download(quin, quinBook)).status).toBe(200);
			await db.update(syncBooks).set({ mergedInto: null }).where(origin);
			expect((await download(quin, quinBook)).status, "deleted, not merged").toBe(404);
		} finally {
			await db.update(syncBooks).set({ deleted: false, mergedInto: null }).where(origin);
			await db
				.delete(syncBooks)
				.where(and(eq(syncBooks.userId, pia), eq(syncBooks.bookId, "aa000002")));
		}
		expect((await download(quin, quinBook)).status).toBe(200);
	});

	test("a copy never stores the friend's file in its own account", async () => {
		const res = await reserveOriginal(store, quin, {
			bookId: quinBook,
			sha256: SHA,
			bytes: 4096,
			partBytes: ORIGINAL_PART_BYTES,
			parts: [SHA],
		});
		expect(res.status).toBe(404);
		expect(
			await db.select().from(syncOriginalFiles).where(eq(syncOriginalFiles.userId, quin)),
		).toEqual([]);
	});

	describe("the copy's file", () => {
		test("is refused while the owner is restricted from sharing", async () => {
			await db.transaction((tx) =>
				suspendSharing(tx, {
					userId: pia,
					until: new Date(now.getTime() + DAY_MS),
					reason: "test",
					noticeId: null,
					createdBy: pia,
				}),
			);
			expect((await download(quin, quinBook)).status).toBe(404);
			await db.delete(socialRestriction).where(eq(socialRestriction.userId, pia));
			expect((await download(quin, quinBook)).status).toBe(200);
		});

		test("is refused while the owner is banned", async () => {
			await db.update(user).set({ banned: true }).where(eq(user.id, pia));
			expect(await readable(quin, quinBook)).toBeNull();
			await db.update(user).set({ banned: false }).where(eq(user.id, pia));
			expect(await readable(quin, quinBook)).not.toBeNull();
		});

		test("is refused with a block either way", async () => {
			for (const [blockerId, blockedId] of [
				[pia, quin],
				[quin, pia],
			] as const) {
				await db.insert(socialBlock).values({ blockerId, blockedId });
				expect((await download(quin, quinBook)).status).toBe(404);
				await db.delete(socialBlock).where(eq(socialBlock.blockerId, blockerId));
			}
			expect((await download(quin, quinBook)).status).toBe(200);
		});

		test("is refused once the owner's file is no longer synced, or not of this book", async () => {
			await db
				.update(syncOriginalFiles)
				.set({ state: "pending" })
				.where(eq(syncOriginalFiles.userId, pia));
			expect((await download(quin, quinBook)).status).toBe(404);
			await db
				.update(syncOriginalFiles)
				.set({ state: "ready" })
				.where(eq(syncOriginalFiles.userId, pia));

			await db
				.update(syncBooks)
				.set({ sourceSha256: OTHER_SHA })
				.where(and(eq(syncBooks.userId, pia), eq(syncBooks.bookId, "aa000001")));
			expect(await readable(quin, quinBook)).toBeNull();
			await db
				.update(syncBooks)
				.set({ sourceSha256: SHA })
				.where(and(eq(syncBooks.userId, pia), eq(syncBooks.bookId, "aa000001")));
			expect(await readable(quin, quinBook)).not.toBeNull();
		});

		test("without it a joiner gets no copy, not even of a same-file member's own book", async () => {
			const rosaMember = and(
				eq(buddyReadMember.buddyReadId, readId),
				eq(buddyReadMember.userId, rosa),
			);
			const before = await member(rosa);
			try {
				await db.insert(syncBooks).values(pageRow(rosa, "bb000003", {}));
				await db.insert(syncOriginalFiles).values({
					userId: rosa,
					sha256: SHA,
					bytes: 4096,
					state: "ready",
					objectKey: `orig/${rosa}/${SHA}`,
				});
				await db
					.update(buddyReadMember)
					.set({ state: "active", leftAt: null, bookId: "bb000003" })
					.where(rosaMember);
				await db
					.update(syncOriginalFiles)
					.set({ state: "pending" })
					.where(eq(syncOriginalFiles.userId, pia));
				await inviteToBuddyRead(pia, readId, [tom]);
				await expect(accept(tom)).rejects.toMatchObject({ code: "needs_same_file" });
				expect(await db.select().from(syncBooks).where(eq(syncBooks.userId, tom))).toEqual([]);
			} finally {
				await db
					.update(syncOriginalFiles)
					.set({ state: "ready" })
					.where(eq(syncOriginalFiles.userId, pia));
				await db
					.update(buddyReadMember)
					.set({ state: before.state, leftAt: before.leftAt, bookId: before.bookId })
					.where(rosaMember);
				await db.delete(syncOriginalFiles).where(eq(syncOriginalFiles.userId, rosa));
				await db
					.delete(syncBooks)
					.where(and(eq(syncBooks.userId, rosa), eq(syncBooks.bookId, "bb000003")));
			}
		});

		test("is refused once the member leaves the read", async () => {
			await leaveBuddyRead(quin, readId);
			expect((await download(quin, quinBook)).status).toBe(404);
			await db
				.update(buddyReadMember)
				.set({ state: "active", leftAt: null })
				.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, quin)));
			expect((await download(quin, quinBook)).status).toBe(200);
		});

		test("is refused once another of the owner's books of that file is taken down", async () => {
			const twin = and(eq(syncBooks.userId, pia), eq(syncBooks.bookId, "aa000003"));
			try {
				await db.insert(syncBooks).values(pageRow(pia, "aa000003", {}));
				await db.insert(socialTakedown).values({
					scope: "origin",
					userId: pia,
					bookId: "aa000003",
					originUserId: pia,
					originBookId: "aa000003",
				});
				expect((await download(quin, quinBook)).status).toBe(404);
			} finally {
				await db
					.delete(socialTakedown)
					.where(and(eq(socialTakedown.userId, pia), eq(socialTakedown.bookId, "aa000003")));
				await db.delete(syncBooks).where(twin);
			}
			expect((await download(quin, quinBook)).status).toBe(200);
		});

		test("is refused for good after a takedown of the origin", async () => {
			await db.insert(socialTakedown).values({
				scope: "origin",
				userId: pia,
				bookId: "aa000001",
				originUserId: pia,
				originBookId: "aa000001",
			});
			expect((await download(quin, quinBook)).status).toBe(404);
			// The owner keeps her own file.
			expect((await download(pia, "aa000001")).status).toBe(200);
		});
	});

	test("a friend without the file cannot join a read whose file is not synced", async () => {
		const { buddyReadId } = await createBuddyRead(uma, { bookId: "dd000001", inviteeIds: [quin] });
		await expect(accept(quin, buddyReadId)).rejects.toMatchObject({ code: "needs_same_file" });
		expect(
			await db
				.select()
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, quin), eq(syncBooks.originUserId, uma))),
		).toEqual([]);
	});
});
