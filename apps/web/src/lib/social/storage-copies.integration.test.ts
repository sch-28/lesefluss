// @vitest-environment node
//
// LESE-368.6: buddy reads on storage books through storage copies, against a
// real Postgres database. Skipped when DATABASE_URL is unset. The tests build
// on each other's state in file order; run the file, not single tests.
import { randomUUID } from "node:crypto";
import {
	parseSyncCapabilities,
	type SyncBook,
	type SyncPayload,
	type SyncResponse,
	type SyncResponseBook,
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
	syncConnectors,
	syncOriginalFiles,
} from "~/db/schema";
import { suspendSharing } from "~/lib/moderation/restrictions";
import { withheldBookIds } from "~/lib/sync-capability-gate";
import { Route as SyncRoute } from "~/routes/api/sync";
import { createBuddyRead, inviteToBuddyRead, respondToBuddyReadInvite } from "./buddy-reads";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";
import { originalReadableByCopy, storageCopyPlaces } from "./page-book-copy";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const DAY_MS = 86_400_000;
const SHA = "e".repeat(64);
const PAGES = 10_000;
const CONNECTOR = "a1b2c3d4";
const PATH = "comics/one.cbz";
const OLD_APP = "tokenizer:v2,book-revisions,book-format:v1,page-books:v1";
const APP = `${OLD_APP},storage-copies`;

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("storage copies (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const names = ["owen", "mia", "ned", "olga", "zoe"] as const;
	const id = Object.fromEntries(names.map((n) => [n, `test-stc-${n}-${run}`])) as Record<
		(typeof names)[number],
		string
	>;
	const all = Object.values(id);
	// Owen streams the comic from his storage and never synced its file. Mia joins
	// with a storage copy, ned with his own file, olga runs an app without
	// storage copies, zoe is a friend who joins while owen may not share.
	const { owen, mia, ned, olga, zoe } = id;
	const now = new Date();
	let readId = "";
	let miaBook = "";
	const ownerBook = and(eq(syncBooks.userId, owen), eq(syncBooks.bookId, "ff000001"));

	function pageRow(
		userId: string,
		bookId: string,
		extra: Partial<typeof syncBooks.$inferInsert> = {},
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
			updatedAt: new Date(now.getTime() - DAY_MS),
			...extra,
		};
	}
	async function accept(userId: string, capabilities = APP) {
		const invite = await db.query.buddyReadInvite.findFirst({
			where: (t, { and, eq }) =>
				and(eq(t.buddyReadId, readId), eq(t.inviteeId, userId), eq(t.status, "pending")),
		});
		if (!invite) throw new Error(`no pending invite for ${userId}`);
		return respondToBuddyReadInvite(
			userId,
			invite.id,
			"accept",
			new Date(),
			parseSyncCapabilities(capabilities),
		);
	}
	async function pull(as: string, capabilities = APP): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", {
				headers: { "X-Sync-Capabilities": capabilities },
			}),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return (await res.json()) as SyncResponse;
	}
	async function pulledCopy(capabilities = APP): Promise<SyncResponseBook | undefined> {
		return (await pull(mia, capabilities)).books.find((b) => b.bookId === miaBook);
	}
	async function push(as: string, books: Partial<SyncBook>[], extra: Partial<SyncPayload> = {}) {
		const payload = {
			books,
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...extra,
		} as unknown as SyncPayload;
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Sync-Capabilities": APP },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		expect([res.ok, res.ok ? "" : await res.text()]).toEqual([true, ""]);
	}
	async function storedPlaceOf(userId: string, bookId: string) {
		const [row] = await db
			.select({
				sourceConnectorId: syncBooks.sourceConnectorId,
				sourcePath: syncBooks.sourcePath,
				wordPosition: syncBooks.wordPosition,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		return row;
	}
	const placesOf = (userId: string) => storageCopyPlaces(db, userId, new Date());

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		await db
			.insert(user)
			.values(all.map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })));
		for (const n of names) await claimHandle(id[n], `${n}_${run}`, n);
		for (const friend of [mia, ned, olga, zoe]) {
			await db.transaction((tx) => createFriendship(tx, owen, friend, now));
		}
		await db.transaction((tx) => createFriendship(tx, mia, zoe, now));
		await db.insert(syncBooks).values([
			pageRow(owen, "ff000001", { sourceConnectorId: CONNECTOR, sourcePath: PATH }),
			// Opened from storage but never read whole: no fingerprint yet.
			pageRow(owen, "ff000002", {
				sourceSha256: null,
				sourceConnectorId: CONNECTOR,
				sourcePath: "comics/two.cbz",
			}),
			pageRow(ned, "ab000001"),
		]);
		await db.insert(syncConnectors).values({
			userId: owen,
			connectorId: CONNECTOR,
			kind: "s3",
			label: "Owen's comics",
			displayHost: "s3.secret-host.test",
			createdAt: now,
			updatedAt: now,
		});
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db.delete(socialTakedown).where(inArray(socialTakedown.userId, all));
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, all));
		await db.delete(syncOriginalFiles).where(inArray(syncOriginalFiles.userId, all));
		await db.delete(syncConnectors).where(inArray(syncConnectors.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("a storage book without a fingerprint cannot start a read", async () => {
		await expect(
			createBuddyRead(owen, { bookId: "ff000002", inviteeIds: [mia] }),
		).rejects.toMatchObject({ code: "not_shareable" });
	});

	test("a friend joins a storage book's read with a copy that holds no file and no place", async () => {
		({ buddyReadId: readId } = await createBuddyRead(owen, {
			bookId: "ff000001",
			inviteeIds: [mia, ned, olga],
		}));
		const joined = await accept(mia);
		miaBook = joined.bookId ?? "";
		expect(miaBook).not.toBe("");
		const [copy] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, mia), eq(syncBooks.bookId, miaBook)));
		expect(copy).toMatchObject({
			originUserId: owen,
			originBookId: "ff000001",
			positionUnit: "page",
			sourceSha256: SHA,
			content: null,
			sourceConnectorId: null,
			sourcePath: null,
		});
		expect(await originalReadableByCopy(db, mia, miaBook, new Date())).toBeNull();
	});

	test("the pull carries the owner's place and connection name, never its address", async () => {
		const pulled = await pulledCopy();
		expect(pulled).toMatchObject({
			isCopy: true,
			sourceConnectorId: CONNECTOR,
			sourcePath: PATH,
			sourceConnectorLabel: "Owen's comics",
			sourceOwnerId: owen,
		});
		expect(JSON.stringify(pulled)).not.toContain("secret-host");
		// The owner's own book carries its own place and no label.
		const own = (await pull(owen)).books.find((b) => b.bookId === "ff000001");
		expect(own).toMatchObject({ sourceConnectorId: CONNECTOR, sourcePath: PATH });
		expect(own).not.toHaveProperty("sourceConnectorLabel");
	});

	test("removing the connection a friend shared keeps her copy and her place in the read (LESE-377)", async () => {
		const at = Date.now();
		const received = {
			connectorId: "e5f6a7b8",
			kind: "s3" as const,
			label: "Owen's comics",
			displayHost: "s3.example.test",
			plainHttp: false,
			createdAt: at,
			sharedBy: owen,
			sharedByConnectorId: CONNECTOR,
			sharedByName: "Owen",
		};
		await push(mia, [], { connectors: [{ ...received, deleted: false, updatedAt: at }] });
		await push(mia, [], { connectors: [{ ...received, deleted: true, updatedAt: at + 1 }] });
		const [member] = await db
			.select({ state: buddyReadMember.state })
			.from(buddyReadMember)
			.where(and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, mia)));
		expect(member?.state).toBe("active");
		const [copy] = await db
			.select({ deleted: syncBooks.deleted })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, mia), eq(syncBooks.bookId, miaBook)));
		expect(copy?.deleted).toBe(false);
		const link = await db
			.select()
			.from(syncBookCopy)
			.where(and(eq(syncBookCopy.userId, mia), eq(syncBookCopy.bookId, miaBook)));
		expect(link).toHaveLength(1);
		expect(await pulledCopy()).toMatchObject({ isCopy: true, sourcePath: PATH });
	});

	test("a friend with the same file joins with her own book, no copy", async () => {
		expect((await accept(ned)).bookId).toBe("ab000001");
		expect(await db.select().from(syncBookCopy).where(eq(syncBookCopy.userId, ned))).toEqual([]);
	});

	test("copies follow the owner's place on the next pull", async () => {
		await db.update(syncBooks).set({ sourcePath: "comics/moved/one.cbz" }).where(ownerBook);
		expect(await pulledCopy()).toMatchObject({
			sourceConnectorId: CONNECTOR,
			sourcePath: "comics/moved/one.cbz",
		});
		await db.update(syncBooks).set({ sourcePath: PATH }).where(ownerBook);
	});

	test("the owner's merge keeps the copy on the place of the book she kept", async () => {
		try {
			await db.insert(syncBooks).values(
				pageRow(owen, "ff000003", {
					sourceConnectorId: CONNECTOR,
					sourcePath: "comics/kept.cbz",
				}),
			);
			await db.update(syncBooks).set({ deleted: true, mergedInto: "ff000003" }).where(ownerBook);
			expect((await pulledCopy())?.sourcePath).toBe("comics/kept.cbz");
			await db.update(syncBooks).set({ mergedInto: null }).where(ownerBook);
			expect(await pulledCopy(), "deleted, not merged").not.toHaveProperty("sourcePath");
		} finally {
			await db.update(syncBooks).set({ deleted: false, mergedInto: null }).where(ownerBook);
			await db
				.delete(syncBooks)
				.where(and(eq(syncBooks.userId, owen), eq(syncBooks.bookId, "ff000003")));
		}
	});

	test("a member's push of a place onto her copy is refused", async () => {
		const entry = (extra: Partial<SyncBook>): Partial<SyncBook> => ({
			bookId: miaBook,
			title: "Comic",
			author: null,
			fileSize: 0,
			wordCount: PAGES,
			wordPosition: 1_000,
			content: "",
			chapterStatus: "fetched",
			deleted: false,
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "cbz",
			updatedAt: Date.now() + 1_000,
			...extra,
		});
		await push(mia, [entry({ sourceConnectorId: "deadbeef", sourcePath: "anything/else.cbz" })]);
		expect(await storedPlaceOf(mia, miaBook)).toEqual({
			sourceConnectorId: null,
			sourcePath: null,
			wordPosition: 1_000,
		});
		// What she pulled and pushes back is refused too: only the pull sets it.
		await push(mia, [
			entry({
				sourceConnectorId: CONNECTOR,
				sourcePath: PATH,
				wordPosition: 1_500,
				updatedAt: Date.now() + 2_000,
			}),
		]);
		expect(await storedPlaceOf(mia, miaBook)).toEqual({
			sourceConnectorId: null,
			sourcePath: null,
			wordPosition: 1_500,
		});
		expect(await pulledCopy()).toMatchObject({ sourceConnectorId: CONNECTOR, sourcePath: PATH });
	});

	test("a copy row holding a place from before keeps none after a push", async () => {
		const copy = and(eq(syncBooks.userId, mia), eq(syncBooks.bookId, miaBook));
		await db
			.update(syncBooks)
			.set({ sourceConnectorId: "deadbeef", sourcePath: "x.cbz" })
			.where(copy);
		await push(mia, [
			{
				bookId: miaBook,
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
				updatedAt: Date.now() + 3_000,
			},
		]);
		expect(await storedPlaceOf(mia, miaBook)).toEqual({
			sourceConnectorId: null,
			sourcePath: null,
			wordPosition: 2_000,
		});
	});

	test("a former member gets no place, owner or name, only that the copy has a place", async () => {
		const miaMember = and(eq(buddyReadMember.buddyReadId, readId), eq(buddyReadMember.userId, mia));
		await db.update(buddyReadMember).set({ state: "left", leftAt: new Date() }).where(miaMember);
		const left = await pulledCopy();
		expect(left).toMatchObject({ isCopy: true, sourcePlaceWithheld: true });
		for (const field of [
			"sourceConnectorId",
			"sourcePath",
			"sourceConnectorLabel",
			"sourceOwnerId",
		]) {
			expect(left).not.toHaveProperty(field);
		}
		expect(JSON.stringify(left)).not.toContain(PATH);
		// An app without storage copies still never receives the copy.
		expect(await withheldBookIds(db, mia, parseSyncCapabilities(OLD_APP))).toContain(miaBook);

		await db.update(buddyReadMember).set({ state: "active", leftAt: null }).where(miaMember);
		const back = await pulledCopy();
		expect(back).toMatchObject({
			sourceConnectorId: CONNECTOR,
			sourcePath: PATH,
			sourceOwnerId: owen,
		});
		expect(back?.sourceConnectorLabel).toBe("Owen's comics");
		expect(back).not.toHaveProperty("sourcePlaceWithheld");
	});

	test("the connection name comes only of a live connection", async () => {
		const connector = and(
			eq(syncConnectors.userId, owen),
			eq(syncConnectors.connectorId, CONNECTOR),
		);
		await db.update(syncConnectors).set({ deleted: true }).where(connector);
		expect((await pulledCopy())?.sourceConnectorLabel).toBeNull();
		await db.update(syncConnectors).set({ deleted: false }).where(connector);
	});

	test("an app without storage copies is asked to update on accept, and gets no copy", async () => {
		await expect(accept(olga, OLD_APP)).rejects.toMatchObject({ code: "update_required" });
		expect(await db.select().from(syncBooks).where(eq(syncBooks.userId, olga))).toEqual([]);
	});

	test("an app without storage copies has the copy withheld from its pull and push", async () => {
		const old = await pull(mia, OLD_APP);
		expect(old.books.map((b) => b.bookId)).not.toContain(miaBook);
		expect(await withheldBookIds(db, mia, parseSyncCapabilities(OLD_APP))).toContain(miaBook);
		expect(await withheldBookIds(db, mia, parseSyncCapabilities(APP))).not.toContain(miaBook);
		// The owner's own storage book never needs it.
		expect((await pull(owen, OLD_APP)).books.map((b) => b.bookId)).toContain("ff000001");
	});

	describe("no storage copy while the owner may not share it", () => {
		// Mia hosts from here, so zoe's invite comes from a member whose book is a storage copy:
		// only the owner's sharing rules in the copy path can stop zoe's copy.
		beforeAll(async () => {
			await db.update(buddyRead).set({ hostId: mia }).where(eq(buddyRead.id, readId));
			await inviteToBuddyRead(mia, readId, [zoe]);
		});

		async function expectNoCopy() {
			await expect(accept(zoe)).rejects.toMatchObject({ code: "needs_same_file" });
			expect(await db.select().from(syncBooks).where(eq(syncBooks.userId, zoe))).toEqual([]);
			expect((await placesOf(mia)).has(miaBook)).toBe(false);
		}

		test("the owner is restricted from sharing", async () => {
			await db.transaction((tx) =>
				suspendSharing(tx, {
					userId: owen,
					until: new Date(now.getTime() + DAY_MS),
					reason: "test",
					noticeId: null,
					createdBy: owen,
				}),
			);
			try {
				await expectNoCopy();
			} finally {
				await db.delete(socialRestriction).where(eq(socialRestriction.userId, owen));
			}
			expect((await placesOf(mia)).has(miaBook)).toBe(true);
		});

		test("the owner is banned", async () => {
			await db.update(user).set({ banned: true }).where(eq(user.id, owen));
			try {
				await expectNoCopy();
			} finally {
				await db.update(user).set({ banned: false }).where(eq(user.id, owen));
			}
		});

		test("a block either way hides the place from the copy", async () => {
			for (const [blockerId, blockedId] of [
				[owen, mia],
				[mia, owen],
			]) {
				await db.insert(socialBlock).values({ blockerId, blockedId });
				try {
					expect((await placesOf(mia)).has(miaBook)).toBe(false);
				} finally {
					await db.delete(socialBlock).where(eq(socialBlock.blockerId, blockerId));
				}
			}
			expect((await placesOf(mia)).has(miaBook)).toBe(true);
		});

		test("another of the owner's books of the file is taken down", async () => {
			await db.insert(syncBooks).values(pageRow(owen, "ff000004"));
			await db.insert(socialTakedown).values({
				scope: "origin",
				userId: owen,
				bookId: "ff000004",
				originUserId: owen,
				originBookId: "ff000004",
			});
			try {
				await expectNoCopy();
				expect(await pulledCopy()).not.toHaveProperty("sourcePath");
			} finally {
				await db.delete(socialTakedown).where(eq(socialTakedown.bookId, "ff000004"));
			}
			expect((await placesOf(mia)).has(miaBook)).toBe(true);
		});

		test("the book itself is taken down", async () => {
			await db.insert(socialTakedown).values({
				scope: "origin",
				userId: owen,
				bookId: "ff000001",
				originUserId: owen,
				originBookId: "ff000001",
			});
			await expect(accept(zoe)).rejects.toMatchObject({ code: "unavailable" });
			expect((await placesOf(mia)).has(miaBook)).toBe(false);
		});
	});
});
