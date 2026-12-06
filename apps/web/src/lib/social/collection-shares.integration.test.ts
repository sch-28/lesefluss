// @vitest-environment node
//
// Collection sharing against a real Postgres database. Skipped when DATABASE_URL is unset.
// Every test shares its own collection id; users, friendships and the sender's daily cap are shared.
import { randomUUID } from "node:crypto";
import {
	COLLECTION_ENTRY_TITLE_MAX,
	COLLECTION_SHARE_ENTRIES_MAX,
	CollectionShareBodySchema,
	collectionShareMatcher,
	SHARE_DAILY_LIMIT,
} from "@lesefluss/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	socialCollectionShare,
	socialCollectionTakedown,
	socialHandle,
	socialNotice,
	socialNotification,
	socialRestriction,
	socialShareConsent,
	syncCollectionBooks,
	syncCollectionEntries,
	syncCollections,
} from "~/db/schema";
import { decideNotice } from "~/lib/moderation/decide";
import { createNotice } from "~/lib/moderation/notices";
import { suspendSharing } from "~/lib/moderation/restrictions";
import {
	listCollectionShares,
	readCollectionShare,
	respondToCollectionShare,
	revokeCollectionShare,
	shareCollection,
} from "./collection-shares";
import { blockUser, createFriendship, removeFriend, unblockUser } from "./friends";
import { claimHandle } from "./handle";
import { listInbox } from "./inbox";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const ban = { ban: vi.fn(async () => {}), unban: vi.fn(async () => {}) };
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

describe.skipIf(!hasDb)("collection sharing (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-cshare-a-${run}`;
	const bob = `test-cshare-b-${run}`;
	const carol = `test-cshare-c-${run}`;
	const dave = `test-cshare-d-${run}`;
	const all = [alice, bob, carol, dave];
	const now = new Date();
	let collections = 0;

	const entries = [
		{ title: "The Fellowship", number: 1, sourceSha256: SHA_A },
		{ title: "The Two Towers", number: 2, sourceSha256: SHA_B },
		{ title: "The Return", number: 3 },
	];

	function list(recipientId: string, collectionId = `col-${run}-${collections++}`) {
		return { recipientId, collectionId, name: "Middle-earth", entries, confirmRights: true };
	}
	async function befriend(a: string, b: string) {
		await db.transaction((tx) => createFriendship(tx, a, b, now));
	}
	async function shareRow(id: string) {
		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, id));
		return row;
	}
	async function accepted(sender: string, recipient: string, copyCollectionId: string) {
		const body = list(recipient);
		const { shareId, version } = await shareCollection(sender, body);
		await respondToCollectionShare(recipient, {
			shareId,
			action: "accept",
			version,
			copyCollectionId,
		});
		return { shareId, body };
	}
	async function suspend(userId: string) {
		const restriction = await db.transaction((tx) =>
			suspendSharing(tx, {
				userId,
				until: null,
				reason: "test",
				noticeId: null,
				createdBy: "admin",
				now,
			}),
		);
		return () => db.delete(socialRestriction).where(eq(socialRestriction.id, restriction.id));
	}

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		for (const [id, handle] of [
			[alice, "calice"],
			[bob, "cbob"],
			[carol, "ccarol"],
			[dave, "cdave"],
		] as const) {
			await claimHandle(id, `${handle}_${run}`, handle);
		}
		await befriend(alice, bob);
		await befriend(alice, carol);
	});

	afterAll(async () => {
		await db.delete(socialNotice).where(inArray(socialNotice.targetUserId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db
			.delete(socialCollectionTakedown)
			.where(inArray(socialCollectionTakedown.senderId, all));
		await db.delete(socialShareConsent).where(inArray(socialShareConsent.userId, all));
		await db.delete(socialHandle).where(inArray(socialHandle.userId, all));
		await db.delete(syncCollections).where(inArray(syncCollections.userId, all));
		await db.delete(syncCollectionBooks).where(inArray(syncCollectionBooks.userId, all));
		await db.delete(syncCollectionEntries).where(inArray(syncCollectionEntries.userId, all));
		await db.delete(user).where(inArray(user.id, all));
	});

	test("the first share needs the sender's consent, later ones do not", async () => {
		await expect(
			shareCollection(alice, { ...list(bob), confirmRights: false }),
		).rejects.toMatchObject({ code: "consent_required" });
		const body = list(bob);
		await shareCollection(alice, body);
		const [consent] = await db
			.select()
			.from(socialShareConsent)
			.where(eq(socialShareConsent.userId, alice));
		expect(consent).toBeTruthy();
		await expect(
			shareCollection(alice, { ...list(bob), confirmRights: undefined }),
		).resolves.toMatchObject({ version: 1 });
	});

	test("only a friend can receive a list", async () => {
		await expect(shareCollection(alice, list(dave))).rejects.toMatchObject({ code: "not_found" });
		await expect(shareCollection(dave, list(alice))).rejects.toMatchObject({ code: "not_found" });
	});

	test("a block in either direction refuses the share and ends open ones", async () => {
		await befriend(bob, carol);
		const { shareId } = await shareCollection(bob, list(carol));
		await blockUser(carol, bob);
		expect(await shareRow(shareId)).toMatchObject({
			status: "revoked",
			entries: null,
			matchKey: null,
		});
		await expect(shareCollection(bob, list(carol))).rejects.toMatchObject({ code: "not_found" });
		await expect(shareCollection(carol, list(bob))).rejects.toMatchObject({ code: "not_found" });
		await expect(readCollectionShare(carol, shareId)).rejects.toMatchObject({
			code: "unavailable",
		});
		await unblockUser(carol, bob);
	});

	test("a sender whose sharing is suspended cannot share, and their open list cannot be taken", async () => {
		const { shareId, version } = await shareCollection(alice, list(bob));
		const lift = await suspend(alice);
		try {
			await expect(shareCollection(alice, list(bob))).rejects.toMatchObject({ code: "suspended" });
			await expect(readCollectionShare(bob, shareId)).rejects.toMatchObject({
				code: "unavailable",
			});
			await expect(
				respondToCollectionShare(bob, {
					shareId,
					action: "accept",
					version,
					copyCollectionId: "copy-suspended",
				}),
			).rejects.toMatchObject({ code: "unavailable" });
			const item = (await listInbox(bob, null)).items.find(
				(i) => i.subject?.kind === "collection_share" && i.subject.shareId === shareId,
			);
			expect(item?.subject).toMatchObject({ state: "unavailable" });
		} finally {
			await lift();
		}
	});

	test("the list a recipient reads holds titles, numbers, order and keyed digests, nothing else", async () => {
		const body = list(bob);
		const { shareId } = await shareCollection(alice, {
			...body,
			// Fields a client must not be able to smuggle into a share.
			entries: entries.map((e) => ({
				...e,
				cover: "data:image/png;base64,AAAA",
				fileName: "fellowship.epub",
				locator: "gdrive://file/1",
			})),
			coverImage: "data:image/png;base64,AAAA",
		} as never);
		const snapshot = await readCollectionShare(bob, shareId);
		expect(Object.keys(snapshot).sort()).toEqual(["entries", "key", "name", "shareId", "version"]);
		for (const entry of snapshot.entries) {
			expect(Object.keys(entry).sort()).toEqual(["matchKey", "number", "title"]);
		}
		expect(snapshot.entries.map((e) => [e.title, e.number])).toEqual([
			["The Fellowship", 1],
			["The Two Towers", 2],
			["The Return", 3],
		]);
		expect(snapshot.entries[2]?.matchKey).toBeNull();

		const digest = await collectionShareMatcher(snapshot.key);
		expect(snapshot.entries[0]?.matchKey).toBe(await digest(SHA_A));
		expect(snapshot.entries[1]?.matchKey).toBe(await digest(SHA_B));

		const row = await shareRow(shareId);
		const stored = JSON.stringify(row);
		expect(stored).not.toContain(SHA_A);
		expect(stored).not.toContain(SHA_B);
		expect(stored).not.toContain("fellowship.epub");
		expect(stored).not.toContain("gdrive://");
		expect(stored).not.toContain("data:image");
		expect(Object.keys(row?.entries?.[0] ?? {}).sort()).toEqual(["matchKey", "number", "title"]);
	});

	test("a storage place reaches the recipient only when the sender included it, and only its connection and path", async () => {
		const body = list(bob);
		const place = { connectorId: "a1b2c3d4", path: "comics/fellowship.cbz" };
		const { shareId } = await shareCollection(alice, {
			...body,
			entries: [
				{ ...entries[0], storage: { ...place, secretAccessKey: "do-not-keep" } },
				...entries.slice(1),
			],
		} as never);
		const snapshot = await readCollectionShare(bob, shareId);
		expect(snapshot.entries[0]?.storage).toEqual(place);
		expect(snapshot.entries.slice(1).every((e) => !("storage" in e))).toBe(true);
		const row = await shareRow(shareId);
		expect(JSON.stringify(row)).not.toContain("do-not-keep");
		const inboxSubject = async () =>
			(await listInbox(bob, null)).items.find(
				(i) => i.subject?.kind === "collection_share" && i.subject.shareId === shareId,
			)?.subject;
		expect(await inboxSubject()).toMatchObject({ storagePlaces: true });

		await shareCollection(alice, body);
		const again = await readCollectionShare(bob, shareId);
		expect(again.entries.every((e) => !("storage" in e))).toBe(true);
		expect(await inboxSubject()).not.toHaveProperty("storagePlaces");
		// Alice's later tests share up to the daily limit.
		await db.delete(socialCollectionShare).where(eq(socialCollectionShare.id, shareId));
	});

	test("the same file gets a different digest in every share", async () => {
		const toBob = await shareCollection(alice, list(bob));
		const toCarol = await shareCollection(alice, list(carol));
		const forBob = await readCollectionShare(bob, toBob.shareId);
		const forCarol = await readCollectionShare(carol, toCarol.shareId);
		expect(forBob.key).not.toBe(forCarol.key);
		expect(forBob.entries[0]?.matchKey).not.toBe(forCarol.entries[0]?.matchKey);
	});

	test("only the recipient can read the list; the sender never gets the key", async () => {
		const { shareId } = await shareCollection(alice, list(bob));
		await expect(readCollectionShare(alice, shareId)).rejects.toMatchObject({ code: "not_found" });
		await expect(readCollectionShare(carol, shareId)).rejects.toMatchObject({ code: "not_found" });
		const sent = (await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId);
		expect(sent).toMatchObject({ state: "pending", version: 1 });
		expect(Object.keys(sent ?? {}).sort()).toEqual([
			"collectionId",
			"recipient",
			"shareId",
			"state",
			"updatedAt",
			"version",
		]);
		await expect(
			respondToCollectionShare(carol, { shareId, action: "decline" }),
		).rejects.toMatchObject({ code: "not_found" });
	});

	test("accepting records the copy; sharing again offers an update the friend applies", async () => {
		const { shareId, body } = await accepted(alice, bob, "copy-accept");
		let received = (await listCollectionShares(bob)).received.find((s) => s.shareId === shareId);
		expect(received).toMatchObject({
			state: "accepted",
			copyCollectionId: "copy-accept",
			updateAvailable: false,
		});
		expect(
			(await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId),
		).toMatchObject({ state: "accepted" });
		const before = await readCollectionShare(bob, shareId);

		const again = await shareCollection(alice, {
			...body,
			entries: [...entries, { title: "The Hobbit", number: 0, sourceSha256: SHA_A }],
		});
		expect(again).toEqual({ shareId, version: 2 });
		received = (await listCollectionShares(bob)).received.find((s) => s.shareId === shareId);
		expect(received).toMatchObject({ updateAvailable: true, copyCollectionId: "copy-accept" });
		const update = (await listInbox(bob, null)).items.find(
			(i) => i.type === "collection_share_updated" && i.subject?.kind === "collection_share",
		);
		expect(update?.subject).toMatchObject({ shareId, state: "accepted", entryCount: 4 });

		const after = await readCollectionShare(bob, shareId);
		expect(after.version).toBe(2);
		// An update keeps the share's key, so the copy's links stay comparable.
		expect(after.key).toBe(before.key);
		expect(after.entries).toHaveLength(4);

		await respondToCollectionShare(bob, { shareId, action: "apply", version: 2 });
		received = (await listCollectionShares(bob)).received.find((s) => s.shareId === shareId);
		expect(received).toMatchObject({ updateAvailable: false });
	});

	test("accept needs a pending share, a version and the copy's id", async () => {
		const { shareId } = await shareCollection(alice, list(bob));
		await expect(
			respondToCollectionShare(bob, { shareId, action: "accept", version: 1 }),
		).rejects.toMatchObject({ code: "invalid" });
		await expect(
			respondToCollectionShare(bob, {
				shareId,
				action: "accept",
				version: 9,
				copyCollectionId: "x",
			}),
		).rejects.toMatchObject({ code: "invalid" });
		await expect(
			respondToCollectionShare(bob, { shareId, action: "apply", version: 1 }),
		).rejects.toMatchObject({ code: "unavailable" });
	});

	test("an accept sent again with the same copy succeeds; with another copy it is refused", async () => {
		const { shareId } = await shareCollection(alice, list(bob));
		const accept = (copyCollectionId: string) =>
			respondToCollectionShare(bob, { shareId, action: "accept", version: 1, copyCollectionId });
		await accept("copy-once");
		await accept("copy-once");
		await expect(accept("copy-other")).rejects.toMatchObject({ code: "unavailable" });
		const received = (await listCollectionShares(bob)).received.find((r) => r.shareId === shareId);
		expect(received).toMatchObject({ state: "accepted", copyCollectionId: "copy-once" });
	});

	test("a decline erases the list and stays hidden from the sender", async () => {
		const body = list(bob);
		const { shareId } = await shareCollection(alice, body);
		await respondToCollectionShare(bob, { shareId, action: "decline" });
		expect(await shareRow(shareId)).toMatchObject({
			status: "declined",
			entries: null,
			matchKey: null,
		});
		expect(
			(await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId),
		).toMatchObject({ state: "pending" });
		// Sharing again answers like an update of an unanswered share, and bob is not asked again.
		const notified = async () =>
			(
				await db
					.select()
					.from(socialNotification)
					.where(
						and(eq(socialNotification.recipientId, bob), eq(socialNotification.subjectId, shareId)),
					)
			).length;
		const before = await notified();
		expect(await shareCollection(alice, body)).toEqual({ shareId, version: 2 });
		expect(await notified()).toBe(before);
		expect(await shareRow(shareId)).toMatchObject({ status: "declined", entries: null });
		await expect(readCollectionShare(bob, shareId)).rejects.toMatchObject({ code: "unavailable" });

		// The same after the sender stopped sharing, as with a share nobody answered.
		await revokeCollectionShare(alice, shareId);
		expect((await listCollectionShares(alice)).sent.some((s) => s.shareId === shareId)).toBe(false);
		expect(await shareCollection(alice, body)).toEqual({ shareId, version: 3 });
		expect(
			(await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId),
		).toMatchObject({ state: "pending" });
		expect(await notified()).toBe(before);
	});

	test("unfriending takes a declined share off the sender's list like an unanswered one", async () => {
		await befriend(alice, dave);
		const declined = await shareCollection(alice, list(dave));
		const unanswered = await shareCollection(alice, list(dave));
		await respondToCollectionShare(dave, { shareId: declined.shareId, action: "decline" });
		await removeFriend(alice, dave);
		const sent = (await listCollectionShares(alice)).sent.map((s) => s.shareId);
		expect(sent).not.toContain(declined.shareId);
		expect(sent).not.toContain(unanswered.shareId);
		expect((await shareRow(declined.shareId))?.status).toBe("closed");
	});

	test("a takedown also removes copies of a share the sender stopped, and of earlier rounds", async () => {
		const collectionId = `col-${run}-takedown-stopped`;
		const body = list(bob, collectionId);
		const { shareId } = await shareCollection(alice, body);
		await respondToCollectionShare(bob, {
			shareId,
			action: "accept",
			version: 1,
			copyCollectionId: "copy-round-1",
		});
		await revokeCollectionShare(alice, shareId);
		const again = await shareCollection(alice, body);
		expect(await shareRow(shareId)).toMatchObject({
			status: "pending",
			copyCollectionId: null,
			formerCopyIds: ["copy-round-1"],
		});
		// The friend's app writes the new round into this copy, so a re-share leaves one copy.
		expect((await readCollectionShare(bob, shareId)).formerCopyIds).toEqual(["copy-round-1"]);
		await respondToCollectionShare(bob, {
			shareId,
			action: "accept",
			version: again.version,
			copyCollectionId: "copy-round-2",
		});
		const stamp = new Date(now.getTime() - 60_000);
		for (const copyId of ["copy-round-1", "copy-round-2"]) {
			await db.insert(syncCollections).values({
				userId: bob,
				collectionId: copyId,
				name: "Middle-earth",
				sortOrder: 1,
				ordered: true,
				createdAt: stamp,
				updatedAt: stamp,
			});
		}
		const { id } = await createNotice(bob, {
			targetType: "shared_collection",
			targetUserId: alice,
			subjectId: shareId,
			reason: "illegal",
			text: "This list is not okay.",
		});
		// Stopping the share before the decision does not save the copies.
		await revokeCollectionShare(alice, shareId);
		await decideNotice({ noticeId: id, adminId: "admin", action: "take_down_collection" }, { ban });

		const copies = await db
			.select()
			.from(syncCollections)
			.where(
				and(
					eq(syncCollections.userId, bob),
					inArray(syncCollections.collectionId, ["copy-round-1", "copy-round-2"]),
				),
			);
		expect(copies.map((c) => c.deleted)).toEqual([true, true]);
		expect(
			(await listCollectionShares(bob)).received.find((r) => r.shareId === shareId),
		).toMatchObject({ state: "removed", copyCollectionId: "copy-round-2" });
	});

	test("the sender can revoke: the offer is gone, an accepted copy gets no more updates", async () => {
		const pending = await shareCollection(alice, list(bob));
		await expect(revokeCollectionShare(bob, pending.shareId)).rejects.toMatchObject({
			code: "not_found",
		});
		await revokeCollectionShare(alice, pending.shareId);
		expect(await shareRow(pending.shareId)).toMatchObject({
			status: "revoked",
			entries: null,
			matchKey: null,
		});
		await expect(readCollectionShare(bob, pending.shareId)).rejects.toMatchObject({
			code: "unavailable",
		});
		const notes = await db
			.select()
			.from(socialNotification)
			.where(eq(socialNotification.subjectId, pending.shareId));
		expect(notes).toEqual([]);

		const kept = await accepted(alice, bob, "copy-revoked");
		await revokeCollectionShare(alice, kept.shareId);
		expect((await listCollectionShares(alice)).sent.some((s) => s.shareId === kept.shareId)).toBe(
			false,
		);
		expect((await listCollectionShares(bob)).received.some((s) => s.shareId === kept.shareId)).toBe(
			false,
		);
		await expect(
			respondToCollectionShare(bob, { shareId: kept.shareId, action: "apply", version: 1 }),
		).rejects.toMatchObject({ code: "unavailable" });

		// Sharing it again is a new offer under a new key.
		const again = await shareCollection(alice, kept.body);
		expect(again.shareId).toBe(kept.shareId);
		expect(await shareRow(kept.shareId)).toMatchObject({
			status: "pending",
			appliedVersion: null,
			copyCollectionId: null,
		});
	});

	test("unfriending ends the share", async () => {
		await befriend(bob, dave);
		const { shareId } = await accepted(bob, dave, "copy-unfriend");
		await removeFriend(dave, bob);
		expect(await shareRow(shareId)).toMatchObject({ status: "revoked", entries: null });
		await expect(
			respondToCollectionShare(dave, { shareId, action: "apply", version: 1 }),
		).rejects.toMatchObject({ code: "unavailable" });
	});

	test("untrusted input is bounded", () => {
		const body = list(bob);
		expect(CollectionShareBodySchema.safeParse(body).success).toBe(true);
		const tooMany = Array.from({ length: COLLECTION_SHARE_ENTRIES_MAX + 1 }, () => ({
			title: "t",
		}));
		for (const bad of [
			{ ...body, entries: [] },
			{ ...body, entries: tooMany },
			{ ...body, name: "" },
			{ ...body, name: "n".repeat(10_000) },
			{ ...body, entries: [{ title: "t".repeat(COLLECTION_ENTRY_TITLE_MAX + 1) }] },
			{ ...body, entries: [{ title: "  " }] },
			{ ...body, entries: [{ title: "t", number: -1 }] },
			{ ...body, entries: [{ title: "t", number: Number.POSITIVE_INFINITY }] },
			{ ...body, entries: [{ title: "t", sourceSha256: "not-a-hash" }] },
			{ ...body, collectionId: "c".repeat(101) },
		]) {
			expect(CollectionShareBodySchema.safeParse(bad).success).toBe(false);
		}
		const parsed = CollectionShareBodySchema.parse({
			...body,
			entries: [{ title: "t", cover: "data:image/png;base64,AAAA" }],
		});
		expect(Object.keys(parsed.entries[0] ?? {})).toEqual(["title"]);
	});

	test("a day's shares are capped", async () => {
		await befriend(carol, dave);
		for (let i = 0; i < SHARE_DAILY_LIMIT; i++) await shareCollection(carol, list(dave));
		await expect(shareCollection(carol, list(dave))).rejects.toMatchObject({
			code: "limit_reached",
		});
	});

	test("a recipient who deleted the copy leaves: no more updates, and the sender is not told", async () => {
		const { shareId, body } = await accepted(bob, alice, "copy-left");
		await respondToCollectionShare(alice, { shareId, action: "leave" });
		expect(await shareRow(shareId)).toMatchObject({
			status: "declined",
			matchKey: null,
			entries: null,
			copyCollectionId: null,
			formerCopyIds: ["copy-left"],
		});
		expect((await listCollectionShares(alice)).received.some((r) => r.shareId === shareId)).toBe(
			false,
		);
		expect((await listCollectionShares(bob)).sent.find((s) => s.shareId === shareId)).toMatchObject(
			{ state: "pending" },
		);

		await shareCollection(bob, body);
		const told = await db
			.select({ id: socialNotification.id })
			.from(socialNotification)
			.where(eq(socialNotification.subjectId, shareId));
		expect(told).toEqual([]);
		await expect(
			respondToCollectionShare(alice, { shareId, action: "leave" }),
		).rejects.toMatchObject({ code: "unavailable" });
	});

	test("a first share that loses the race to another first share of the same list answers with that share", async () => {
		const body = list(alice);
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let landed: string | undefined;
		let holderPid: number | undefined;
		const first = db.transaction(async (tx) => {
			const pid = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
			holderPid = pid.rows[0]?.pid;
			const [row] = await tx
				.insert(socialCollectionShare)
				.values({
					senderId: bob,
					recipientId: alice,
					collectionId: body.collectionId,
					name: body.name,
				})
				.returning({ id: socialCollectionShare.id });
			landed = row?.id;
			await held;
		});
		await vi.waitFor(() => expect(landed).toBeDefined());
		const second = shareCollection(bob, body);
		// Other test files run against the same database at the same time, so any lock
		// wait is not enough: only a session blocked by this transaction is the second share.
		await vi.waitFor(
			async () => {
				const waiting = await db.execute(
					sql`select 1 from pg_stat_activity where ${holderPid}::int = any(pg_blocking_pids(pid))`,
				);
				expect(waiting.rows.length).toBeGreaterThan(0);
			},
			{ timeout: 5000 },
		);
		release();
		await first;
		expect(await second).toEqual({ shareId: landed, version: 1 });
		const rows = await db
			.select({ id: socialCollectionShare.id })
			.from(socialCollectionShare)
			.where(
				and(
					eq(socialCollectionShare.senderId, bob),
					eq(socialCollectionShare.collectionId, body.collectionId),
				),
			);
		expect(rows).toEqual([{ id: landed }]);
	});

	test("a takedown holds when the reported share and later every share row is gone", async () => {
		await befriend(bob, dave);
		const collectionId = `col-${run}-survives`;
		const toAlice = await shareCollection(bob, list(alice, collectionId));
		const toDave = await shareCollection(bob, list(dave, collectionId));
		await respondToCollectionShare(dave, {
			shareId: toDave.shareId,
			action: "accept",
			version: 1,
			copyCollectionId: "copy-survives",
		});
		await db.insert(syncCollections).values({
			userId: dave,
			collectionId: "copy-survives",
			name: "Middle-earth",
			sortOrder: 1,
			ordered: true,
			createdAt: now,
			updatedAt: now,
		});
		const { id } = await createNotice(alice, {
			targetType: "shared_collection",
			targetUserId: bob,
			subjectId: toAlice.shareId,
			reason: "illegal",
			text: "This list is not okay.",
		});
		// What deleting the reporter's account does to her share row.
		await db.delete(socialCollectionShare).where(eq(socialCollectionShare.id, toAlice.shareId));
		await decideNotice({ noticeId: id, adminId: "admin", action: "take_down_collection" }, { ban });

		expect(await shareRow(toDave.shareId)).toMatchObject({ status: "taken_down" });
		const [copy] = await db
			.select()
			.from(syncCollections)
			.where(
				and(eq(syncCollections.userId, dave), eq(syncCollections.collectionId, "copy-survives")),
			);
		expect(copy?.deleted).toBe(true);

		await db
			.delete(socialCollectionShare)
			.where(eq(socialCollectionShare.collectionId, collectionId));
		await expect(shareCollection(bob, list(dave, collectionId))).rejects.toMatchObject({
			code: "not_shareable",
		});
	});

	test("a takedown removes every friend's copy, and the list can never be shared or applied again", async () => {
		const collectionId = `col-${run}-takedown`;
		const toBob = await shareCollection(alice, list(bob, collectionId));
		const toCarol = await shareCollection(alice, list(carol, collectionId));
		await respondToCollectionShare(bob, {
			shareId: toBob.shareId,
			action: "accept",
			version: 1,
			copyCollectionId: "copy-takedown",
		});
		const stamp = new Date(now.getTime() - 60_000);
		for (const userId of [bob, alice]) {
			await db.insert(syncCollections).values({
				userId,
				collectionId: userId === bob ? "copy-takedown" : collectionId,
				name: "Middle-earth",
				sortOrder: 1,
				ordered: true,
				createdAt: stamp,
				updatedAt: stamp,
			});
		}
		await db.insert(syncCollectionBooks).values({
			userId: bob,
			collectionId: "copy-takedown",
			bookId: "bobs-own-book",
			seriesIndex: 1,
			updatedAt: stamp,
		});
		await db.insert(syncCollectionEntries).values({
			userId: bob,
			entryId: `entry-${run}`,
			collectionId: "copy-takedown",
			title: "The Two Towers",
			seriesIndex: 2,
			createdAt: stamp,
			updatedAt: stamp,
		});

		await expect(
			createNotice(dave, {
				targetType: "shared_collection",
				targetUserId: alice,
				subjectId: toBob.shareId,
				reason: "copyright",
				text: "I never received this list.",
			}),
		).rejects.toMatchObject({ code: "not_found" });
		const { id } = await createNotice(bob, {
			targetType: "shared_collection",
			targetUserId: alice,
			subjectId: toBob.shareId,
			reason: "illegal",
			text: "This list is not okay.",
		});
		const [notice] = await db.select().from(socialNotice).where(eq(socialNotice.id, id));
		expect(notice).toMatchObject({
			targetRef: toBob.shareId,
			targetSnapshot: { name: "Middle-earth", ownerHandle: `calice_${run}` },
		});
		await decideNotice({ noticeId: id, adminId: "admin", action: "take_down_collection" }, { ban });

		for (const shareId of [toBob.shareId, toCarol.shareId]) {
			expect(await shareRow(shareId)).toMatchObject({
				status: "taken_down",
				entries: null,
				matchKey: null,
			});
		}
		const [copy] = await db
			.select()
			.from(syncCollections)
			.where(
				and(eq(syncCollections.userId, bob), eq(syncCollections.collectionId, "copy-takedown")),
			);
		expect(copy?.deleted).toBe(true);
		expect(copy?.updatedAt.getTime()).toBeGreaterThan(stamp.getTime());
		const [membership] = await db
			.select()
			.from(syncCollectionBooks)
			.where(eq(syncCollectionBooks.collectionId, "copy-takedown"));
		expect(membership?.deleted).toBe(true);
		const [entry] = await db
			.select()
			.from(syncCollectionEntries)
			.where(eq(syncCollectionEntries.entryId, `entry-${run}`));
		expect(entry?.deleted).toBe(true);
		// The sender's own collection is theirs and stays.
		const [own] = await db
			.select()
			.from(syncCollections)
			.where(
				and(eq(syncCollections.userId, alice), eq(syncCollections.collectionId, collectionId)),
			);
		expect(own?.deleted).toBe(false);

		expect(
			(await listCollectionShares(bob)).received.find((s) => s.shareId === toBob.shareId),
		).toMatchObject({ state: "removed", copyCollectionId: "copy-takedown", sender: null });
		const told = await db
			.select({ recipientId: socialNotification.recipientId, type: socialNotification.type })
			.from(socialNotification)
			.where(eq(socialNotification.subjectId, `${id}:${toBob.shareId}`));
		expect(told).toEqual([{ recipientId: bob, type: "share_removed" }]);
		const bobInbox = (await listInbox(bob, null)).items;
		expect(bobInbox.some((i) => i.type === "share_removed" && i.actor === null)).toBe(true);
		expect(
			bobInbox.some(
				(i) => i.subject?.kind === "collection_share" && i.subject.shareId === toBob.shareId,
			),
		).toBe(false);
		// Carol never accepted: her offer just disappears.
		expect((await listInbox(carol, null)).items.some((i) => i.type === "share_removed")).toBe(
			false,
		);

		await expect(readCollectionShare(bob, toBob.shareId)).rejects.toMatchObject({
			code: "unavailable",
		});
		await expect(
			respondToCollectionShare(bob, { shareId: toBob.shareId, action: "apply", version: 1 }),
		).rejects.toMatchObject({ code: "unavailable" });
		await expect(
			respondToCollectionShare(carol, {
				shareId: toCarol.shareId,
				action: "accept",
				version: 1,
				copyCollectionId: "copy-late",
			}),
		).rejects.toMatchObject({ code: "unavailable" });
		await expect(shareCollection(alice, list(bob, collectionId))).rejects.toMatchObject({
			code: "not_shareable",
		});
		await befriend(alice, dave);
		await expect(shareCollection(alice, list(dave, collectionId))).rejects.toMatchObject({
			code: "not_shareable",
		});
	});

	test("the share list says whether the user already confirmed they may share", async () => {
		expect((await listCollectionShares(alice)).rightsConfirmed).toBe(true);
		expect((await listCollectionShares(dave)).rightsConfirmed).toBe(false);
	});

	test("the inbox item of a list shared with a read-together ask names the ask", async () => {
		const asked = await shareCollection(alice, { ...list(carol), readTogether: true });
		const plain = await shareCollection(alice, list(carol));
		const subjects = new Map(
			(await listInbox(carol, null)).items
				.filter((i) => i.subject?.kind === "collection_share")
				.map((i) => [i.subject?.kind === "collection_share" ? i.subject.shareId : "", i.subject]),
		);
		expect(subjects.get(asked.shareId)).toMatchObject({ readTogether: true });
		expect(subjects.get(plain.shareId)).not.toHaveProperty("readTogether");
	});

	test("a list taken down before the friend's accept landed is named so her copy goes, and a late accept is refused", async () => {
		const { shareId, version } = await shareCollection(bob, list(dave));
		expect((await listCollectionShares(dave)).removedBeforeAccept).not.toContain(shareId);
		const { id } = await createNotice(dave, {
			targetType: "shared_collection",
			targetUserId: bob,
			subjectId: shareId,
			reason: "illegal",
			text: "This list is not okay.",
		});
		await decideNotice({ noticeId: id, adminId: "admin", action: "take_down_collection" }, { ban });
		const shares = await listCollectionShares(dave);
		expect(shares.removedBeforeAccept).toContain(shareId);
		expect(shares.received.some((r) => r.shareId === shareId)).toBe(false);
		await expect(
			respondToCollectionShare(dave, {
				shareId,
				action: "accept",
				version,
				copyCollectionId: "copy-late-accept",
			}),
		).rejects.toMatchObject({ code: "unavailable" });

		const nearEnd = new Date(now.getTime() + 29 * 86_400_000);
		expect((await listCollectionShares(dave, nearEnd)).removedBeforeAccept).toContain(shareId);
		const later = new Date(now.getTime() + 31 * 86_400_000);
		expect((await listCollectionShares(dave, later)).removedBeforeAccept).not.toContain(shareId);
	});
});
