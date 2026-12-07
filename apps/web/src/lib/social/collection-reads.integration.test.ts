// @vitest-environment node
//
// Reading a shared list together, against a real Postgres database. Skipped when DATABASE_URL is unset.
// Every test shares its own collection over its own files, so tracks never see each other's books.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	buddyRead,
	buddyReadInvite,
	buddyReadMember,
	socialBlock,
	socialCollectionReadEntry,
	socialCollectionShare,
	socialCollectionTakedown,
	socialHandle,
	socialNotice,
	socialNotification,
	socialRestriction,
	socialShareConsent,
	syncBooks,
} from "~/db/schema";
import { decideNotice } from "~/lib/moderation/decide";
import { createNotice } from "~/lib/moderation/notices";
import { suspendSharing } from "~/lib/moderation/restrictions";
import { leaveBuddyRead, removeBuddyReadMember, respondToBuddyReadInvite } from "./buddy-reads";
import { getCollectionRead, setCollectionRead, startCollectionReadEntry } from "./collection-reads";
import {
	listCollectionShares,
	respondToCollectionShare,
	revokeCollectionShare,
	shareCollection,
} from "./collection-shares";
import { blockUser, createFriendship, removeFriend } from "./friends";
import { claimHandle } from "./handle";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const PAGES = 10_000;
const LAST_PAGE = PAGES - 1000;

describe.skipIf(!hasDb)("collection buddy reads (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-cread-a-${run}`;
	const bob = `test-cread-b-${run}`;
	const carol = `test-cread-c-${run}`;
	const dave = `test-cread-d-${run}`;
	const erin = `test-cread-e-${run}`;
	const all = [alice, bob, carol, dave, erin];
	const now = new Date();
	let lists = 0;

	/**
	 * A list of `holds.length` comics, one file each. `holds[i]` says who has the
	 * file of place i: "ab" both, "a" the sender, "b" the recipient, "-" nobody
	 * (the place then carries no file at all).
	 */
	async function sharedList(sender: string, recipient: string, holds: string[]) {
		const n = lists++;
		const shaOf = (i: number) => `${run}${n.toString(16).padStart(4, "0")}${i}`.padEnd(64, "0");
		const bookOf = (who: string, i: number) => `${who === sender ? "s" : "r"}${n}x${i}`;
		const rows = holds.flatMap((h, i) =>
			[h.includes("a") ? sender : null, h.includes("b") ? recipient : null].flatMap((userId) =>
				userId
					? [
							{
								userId,
								bookId: bookOf(userId, i),
								originUserId: userId,
								originBookId: bookOf(userId, i),
								title: `Issue ${i + 1}`,
								author: null,
								content: null,
								wordCount: PAGES,
								wordPosition: 0,
								positionUnit: "page" as const,
								sourceSha256: shaOf(i),
								originalFormat: "cbz",
								updatedAt: now,
							},
						]
					: [],
			),
		);
		if (rows.length > 0) await db.insert(syncBooks).values(rows);
		const body = {
			recipientId: recipient,
			collectionId: `col-${run}-${n}`,
			name: "Run",
			entries: holds.map((h, i) => ({
				title: `Issue ${i + 1}`,
				number: i + 1,
				sourceSha256: h === "-" ? null : shaOf(i),
			})),
			confirmRights: true,
		};
		const { shareId, version } = await shareCollection(sender, body);
		await respondToCollectionShare(recipient, {
			shareId,
			action: "accept",
			version,
			copyCollectionId: `copy-${run}-${n}`,
		});
		return { shareId, version, body, bookOf };
	}
	async function together(sender: string, recipient: string, holds: string[]) {
		const list = await sharedList(sender, recipient, holds);
		await setCollectionRead(sender, { shareId: list.shareId, action: "invite" });
		await setCollectionRead(recipient, { shareId: list.shareId, action: "join" });
		return list;
	}
	/** A place read to in a real sitting, or `{ sitting: false }` a place only looked at. */
	async function setPosition(
		userId: string,
		bookId: string,
		wordPosition: number,
		{ sitting = true } = {},
	) {
		await db
			.update(syncBooks)
			.set({ wordPosition, firstSittingAt: sitting ? new Date() : null })
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	}
	/** The last page shown: the app stores the finish with the place. */
	async function readToEnd(userId: string, bookId: string) {
		await db
			.update(syncBooks)
			.set({ wordPosition: LAST_PAGE, finishedAt: new Date() })
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	}
	async function activeMembers(buddyReadId: string) {
		const rows = await db
			.select({ userId: buddyReadMember.userId })
			.from(buddyReadMember)
			.where(
				and(eq(buddyReadMember.buddyReadId, buddyReadId), eq(buddyReadMember.state, "active")),
			);
		return rows.map((r) => r.userId).sort();
	}
	async function links(shareId: string) {
		return db
			.select()
			.from(socialCollectionReadEntry)
			.where(eq(socialCollectionReadEntry.shareId, shareId));
	}
	async function pendingInvites(buddyReadId: string) {
		return db
			.select()
			.from(buddyReadInvite)
			.where(
				and(eq(buddyReadInvite.buddyReadId, buddyReadId), eq(buddyReadInvite.status, "pending")),
			);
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
	const notFound = { code: "not_found" };
	const ban = { ban: vi.fn(async () => {}), unban: vi.fn(async () => {}) };
	async function readTogetherOf(shareId: string) {
		const [row] = await db
			.select({
				by: socialCollectionShare.readTogetherBy,
				at: socialCollectionShare.readTogetherAt,
			})
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		return row;
	}
	/** One place both read, and one the other started that the sender was only asked to. */
	async function twoPlaces(sender: string, recipient: string) {
		const list = await together(sender, recipient, ["ab", "ab"]);
		const joined = await startCollectionReadEntry(sender, {
			shareId: list.shareId,
			index: 0,
			version: list.version,
		});
		const [invite] = await pendingInvites(joined.buddyReadId);
		await respondToBuddyReadInvite(recipient, invite?.id ?? "", "accept");
		const asked = await startCollectionReadEntry(recipient, {
			shareId: list.shareId,
			index: 1,
			version: list.version,
		});
		expect(await pendingInvites(asked.buddyReadId)).toHaveLength(1);
		return { ...list, joined: joined.buddyReadId, asked: asked.buddyReadId };
	}

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		for (const [id, handle] of [
			[alice, "ralice"],
			[bob, "rbob"],
			[carol, "rcarol"],
			[dave, "rdave"],
			[erin, "rerin"],
		] as const) {
			await claimHandle(id, `${handle}_${run}`, handle);
		}
		for (const [a, b] of [
			[alice, bob],
			[alice, carol],
			[carol, dave],
			[alice, erin],
		] as const) {
			await db.transaction((tx) => createFriendship(tx, a, b, now));
		}
	});

	afterAll(async () => {
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db.delete(socialNotice).where(inArray(socialNotice.targetUserId, all));
		await db
			.delete(socialCollectionTakedown)
			.where(inArray(socialCollectionTakedown.senderId, all));
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, all));
		await db.delete(socialShareConsent).where(inArray(socialShareConsent.userId, all));
		await db.delete(socialHandle).where(inArray(socialHandle.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
	});

	test("the track exists only once both agreed, and only for the two of them", async () => {
		const { shareId, version } = await sharedList(alice, bob, ["ab", "ab"]);
		await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
		await expect(
			startCollectionReadEntry(alice, { shareId, index: 0, version }),
		).rejects.toMatchObject(notFound);
		await expect(setCollectionRead(bob, { shareId, action: "join" })).rejects.toMatchObject({
			code: "unavailable",
		});

		await setCollectionRead(alice, { shareId, action: "invite" });
		await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
		await expect(getCollectionRead(bob, shareId)).rejects.toMatchObject(notFound);
		expect(
			(await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId),
		).toMatchObject({ together: "invited_by_me" });
		expect(
			(await listCollectionShares(bob)).received.find((s) => s.shareId === shareId),
		).toMatchObject({ together: "invited_by_them" });

		// Somebody outside the share can neither read nor change it, whatever its state.
		for (const action of ["invite", "join", "leave"] as const) {
			await expect(setCollectionRead(carol, { shareId, action })).rejects.toMatchObject(notFound);
		}
		await setCollectionRead(bob, { shareId, action: "join" });
		await expect(getCollectionRead(carol, shareId)).rejects.toMatchObject(notFound);
		await expect(
			startCollectionReadEntry(carol, { shareId, index: 0, version }),
		).rejects.toMatchObject(notFound);
		expect(await links(shareId)).toHaveLength(0);

		const track = await getCollectionRead(bob, shareId);
		expect(track.members.map((m) => [m.identity.userId, m.isSelf])).toEqual([
			[bob, true],
			[alice, false],
		]);
		expect(
			(await listCollectionShares(bob)).received.find((s) => s.shareId === shareId),
		).toMatchObject({ together: "active" });
	});

	test("an invite from each side also starts it", async () => {
		const { shareId } = await sharedList(alice, bob, ["ab"]);
		await setCollectionRead(bob, { shareId, action: "invite" });
		await setCollectionRead(alice, { shareId, action: "invite" });
		await expect(getCollectionRead(alice, shareId)).resolves.toMatchObject({ entryCount: 1 });
	});

	test("the share can ask for it, and a decline looks to the sender like no answer yet", async () => {
		const n = lists++;
		const body = {
			recipientId: bob,
			collectionId: `col-${run}-${n}`,
			name: "Run",
			entries: [{ title: "Issue 1", number: 1 }],
			confirmRights: true,
			readTogether: true,
		};
		const { shareId } = await shareCollection(alice, body);
		const [asked] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		expect(asked?.readTogetherBy).toBe(alice);
		const sentRow = async () =>
			(await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId);
		const unanswered = await sentRow();
		await respondToCollectionShare(bob, { shareId, action: "decline" });
		expect(await sentRow()).toMatchObject({
			state: unanswered?.state,
			together: unanswered?.together,
		});
		await shareCollection(alice, body);
		expect(await sentRow()).toMatchObject({ state: "pending", together: "invited_by_me" });
		await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
		expect((await listCollectionShares(bob)).received.find((s) => s.shareId === shareId)).toBe(
			undefined,
		);
	});

	test("sharing again with the ask starts it when the friend asked first", async () => {
		const { shareId, body } = await sharedList(alice, bob, ["ab"]);
		await setCollectionRead(bob, { shareId, action: "invite" });
		await shareCollection(alice, { ...body, readTogether: true });
		await expect(getCollectionRead(alice, shareId)).resolves.toMatchObject({ entryCount: 1 });
	});

	test("both see where each is; the next place is advice and holds nobody back", async () => {
		// Place 4 has no file on either side; place 5 only the sender's.
		const { shareId, bookOf } = await together(alice, bob, ["ab", "ab", "ab", "-", "a"]);
		await readToEnd(alice, bookOf(alice, 0));
		await readToEnd(bob, bookOf(bob, 0));
		await readToEnd(alice, bookOf(alice, 1));
		await setPosition(alice, bookOf(alice, 2), 3000);

		const mine = await getCollectionRead(alice, shareId);
		expect(mine.members[0]).toMatchObject({
			current: { index: 2, number: 3 },
			finishedCount: 2,
			viewerBookId: bookOf(alice, 2),
		});
		expect(mine.members[1]).toMatchObject({
			current: { index: 1, number: 2 },
			finishedCount: 1,
			viewerBookId: bookOf(alice, 1),
		});
		expect(mine.lastShared).toMatchObject({ index: 0 });
		expect(mine.next).toMatchObject({
			place: { index: 1, title: "Issue 2" },
			state: "start",
			mine: "finished",
			theirs: "unread",
			bookId: bookOf(alice, 1),
		});
		expect(mine.skipped).toEqual([{ index: 3, number: 4, title: "Issue 4" }]);
		expect(mine.skippedCount).toBe(1);

		const theirs = await getCollectionRead(bob, shareId);
		expect(theirs.members[0]).toMatchObject({ current: { index: 1 }, isSelf: true });
		expect(theirs.next).toMatchObject({ state: "start", mine: "unread", theirs: "finished" });

		// Both finish 2 and 3: the place only the sender has is next, and only she can start it.
		await readToEnd(bob, bookOf(bob, 1));
		await readToEnd(alice, bookOf(alice, 2));
		await readToEnd(bob, bookOf(bob, 2));
		const late = await getCollectionRead(bob, shareId);
		expect(late.lastShared).toMatchObject({ index: 2 });
		expect(late.skipped.map((p) => p.index)).toEqual([3]);
		expect(late.next).toMatchObject({ place: { index: 4 }, state: "theirs", bookId: null });
		expect((await getCollectionRead(alice, shareId)).next).toMatchObject({ state: "start" });
	});

	test("a list both finished before reading it together starts again at its first place (LESE-335)", async () => {
		const { shareId, version, bookOf } = await sharedList(alice, bob, ["ab", "ab"]);
		for (const index of [0, 1]) {
			await readToEnd(alice, bookOf(alice, index));
			await readToEnd(bob, bookOf(bob, index));
		}
		await new Promise((r) => setTimeout(r, 5));
		await setCollectionRead(alice, { shareId, action: "invite" });
		await setCollectionRead(bob, { shareId, action: "join" });

		const track = await getCollectionRead(alice, shareId);
		expect(track.lastShared).toBeNull();
		expect(track.members.map((m) => m.finishedCount)).toEqual([0, 0]);
		expect(track.next).toMatchObject({ place: { index: 0 }, state: "start" });

		// The new read of the first place counts from its start: the old finish does not end it.
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [invite] = await pendingInvites(buddyReadId);
		await respondToBuddyReadInvite(bob, invite?.id ?? "", "accept");
		const started = await getCollectionRead(alice, shareId);
		expect(started.lastShared).toBeNull();
		expect(started.next).toMatchObject({ place: { index: 0 }, state: "together" });
		expect(started.next?.mine).not.toBe("finished");
		expect(started.next?.theirs).not.toBe("finished");
	});

	test("starting a place is a plain buddy read with the other invited", async () => {
		const { shareId, version, body, bookOf } = await together(alice, bob, ["ab", "ab", "-"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		expect(await activeMembers(buddyReadId)).toEqual([alice]);
		const [invite] = await pendingInvites(buddyReadId);
		expect(invite).toMatchObject({ inviterId: alice, inviteeId: bob });

		expect((await getCollectionRead(alice, shareId)).next).toMatchObject({
			state: "invited",
			buddyReadId,
			inviteId: null,
		});
		const offered = (await getCollectionRead(bob, shareId)).next;
		expect(offered).toMatchObject({ state: "join", buddyReadId, inviteId: invite?.id });

		// A second tap, from either side, starts nothing new.
		await expect(startCollectionReadEntry(alice, { shareId, index: 0, version })).resolves.toEqual({
			buddyReadId,
			inviteId: null,
		});
		await expect(startCollectionReadEntry(bob, { shareId, index: 0, version })).resolves.toEqual({
			buddyReadId,
			inviteId: invite?.id,
		});
		expect(await links(shareId)).toHaveLength(1);

		// The invited side still reads the place alone before joining: nothing is held back.
		await setPosition(bob, bookOf(bob, 0), 2000);
		expect((await getCollectionRead(bob, shareId)).members[0]).toMatchObject({
			current: { index: 0 },
		});

		const joined = await respondToBuddyReadInvite(bob, invite?.id ?? "", "accept");
		expect(joined.bookId).toBe(bookOf(bob, 0));
		expect(await activeMembers(buddyReadId)).toEqual([alice, bob].sort());
		expect((await getCollectionRead(bob, shareId)).next).toMatchObject({
			state: "together",
			buddyReadId,
		});

		await expect(
			startCollectionReadEntry(alice, { shareId, index: 0, version: version + 1 }),
		).rejects.toMatchObject({ code: "unavailable" });
		await expect(
			startCollectionReadEntry(alice, { shareId, index: 3, version }),
		).rejects.toMatchObject({ code: "unavailable" });
		await expect(
			startCollectionReadEntry(alice, { shareId, index: 2, version }),
		).rejects.toMatchObject({ code: "not_shareable" });

		// A re-share moves the place once the friend applied it; its buddy read stays
		// tied to it, and the old version is refused from then on.
		await setPosition(alice, bookOf(alice, 0), 2000);
		const again = await shareCollection(alice, {
			...body,
			entries: [...body.entries].reverse(),
		});
		expect((await getCollectionRead(alice, shareId)).version).toBe(version);
		await respondToCollectionShare(bob, { shareId, action: "apply", version: again.version });
		await expect(
			startCollectionReadEntry(alice, { shareId, index: 0, version }),
		).rejects.toMatchObject({ code: "unavailable" });
		const moved = await getCollectionRead(alice, shareId);
		expect(moved.version).toBe(again.version);
		expect(moved.members[0]).toMatchObject({ current: { index: 2, title: "Issue 1" } });
	});

	test("a place past the start shows as Reading to the friend only after a real sitting (LESE-339)", async () => {
		const { shareId, bookOf } = await together(alice, bob, ["ab"]);
		await setPosition(alice, bookOf(alice, 0), 3000, { sitting: false });
		expect((await getCollectionRead(bob, shareId)).next).toMatchObject({ theirs: "unread" });
		await setPosition(alice, bookOf(alice, 0), 3000);
		expect((await getCollectionRead(bob, shareId)).next).toMatchObject({ theirs: "reading" });
	});

	test("an update the friend has not applied tells the sender nothing of their books", async () => {
		const { shareId, body, bookOf } = await together(alice, bob, ["ab"]);
		// A file only the friend holds, which the sender never had.
		const probe = `${run}ffff`.padEnd(64, "0");
		await db.insert(syncBooks).values({
			userId: bob,
			bookId: `${bookOf(bob, 0)}probe`,
			originUserId: bob,
			originBookId: `${bookOf(bob, 0)}probe`,
			title: "Theirs",
			author: null,
			content: null,
			wordCount: PAGES,
			wordPosition: 3000,
			firstSittingAt: now,
			positionUnit: "page",
			sourceSha256: probe,
			originalFormat: "cbz",
			updatedAt: now,
		});
		const update = await shareCollection(alice, {
			...body,
			entries: [...body.entries, { title: "Probe", number: 2, sourceSha256: probe }],
		});
		const before = await getCollectionRead(alice, shareId);
		expect(before.entryCount).toBe(1);
		expect(before.members[1]).toMatchObject({ finishedCount: 0, current: { index: 0 } });

		await respondToCollectionShare(bob, { shareId, action: "apply", version: update.version });
		const after = await getCollectionRead(alice, shareId);
		expect(after.entryCount).toBe(2);
		expect(after.members[1]).toMatchObject({ current: { index: 1, title: "Probe" } });
	});

	test("a place read in a copy counts as finished once its buddy read is", async () => {
		const { shareId, version, bookOf } = await together(alice, bob, ["ab", "ab"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [invite] = await pendingInvites(buddyReadId);
		await respondToBuddyReadInvite(bob, invite?.id ?? "", "accept");
		// A joiner of a word book reads a server-side copy, which carries no file digest.
		const copyId = `${bookOf(bob, 0)}copy`;
		await db.insert(syncBooks).values({
			userId: bob,
			bookId: copyId,
			originUserId: alice,
			originBookId: bookOf(alice, 0),
			title: "Issue 1",
			author: null,
			content: null,
			wordCount: PAGES,
			wordPosition: LAST_PAGE,
			finishedAt: now,
			positionUnit: "page",
			sourceSha256: null,
			originalFormat: "cbz",
			updatedAt: now,
		});
		await db
			.update(buddyReadMember)
			.set({ bookId: copyId })
			.where(and(eq(buddyReadMember.buddyReadId, buddyReadId), eq(buddyReadMember.userId, bob)));
		await readToEnd(alice, bookOf(alice, 0));
		await db.update(buddyRead).set({ status: "finished" }).where(eq(buddyRead.id, buddyReadId));

		const track = await getCollectionRead(alice, shareId);
		expect(track.lastShared).toMatchObject({ index: 0 });
		expect(track.members[1]).toMatchObject({ finishedCount: 1, current: { index: 1 } });
		expect(track.next).toMatchObject({ place: { index: 1 }, state: "start" });
	});

	test("a lapsed or declined invite to a started place is asked again on join", async () => {
		const { shareId, version, bookOf } = await together(alice, bob, ["ab"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [invite] = await pendingInvites(buddyReadId);
		await respondToBuddyReadInvite(bob, invite?.id ?? "", "decline");
		expect((await getCollectionRead(bob, shareId)).next).toMatchObject({
			state: "join",
			buddyReadId,
			inviteId: null,
			bookId: bookOf(bob, 0),
		});

		const again = await startCollectionReadEntry(bob, { shareId, index: 0, version });
		expect(again.buddyReadId).toBe(buddyReadId);
		const [asked] = await pendingInvites(buddyReadId);
		expect(asked).toMatchObject({ id: again.inviteId, inviterId: alice, inviteeId: bob });
		await respondToBuddyReadInvite(bob, again.inviteId ?? "", "accept");
		expect(await activeMembers(buddyReadId)).toEqual([alice, bob].sort());
		expect(await links(shareId)).toHaveLength(1);
	});

	test("a lapsed invite to a started place is asked again on join", async () => {
		const { shareId, version } = await together(alice, bob, ["ab"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [lapsed] = await pendingInvites(buddyReadId);
		await db
			.update(buddyReadInvite)
			.set({ createdAt: new Date(now.getTime() - 365 * 24 * 3600_000) })
			.where(eq(buddyReadInvite.id, lapsed?.id ?? ""));
		expect((await getCollectionRead(bob, shareId)).next).toMatchObject({
			state: "join",
			buddyReadId,
			inviteId: null,
		});

		const again = await startCollectionReadEntry(bob, { shareId, index: 0, version });
		expect(again.inviteId).not.toBe(lapsed?.id);
		await respondToBuddyReadInvite(bob, again.inviteId ?? "", "accept");
		expect(await activeMembers(buddyReadId)).toEqual([alice, bob].sort());
	});

	const listWithTwoFriends = async (tag: string, hex: string) => {
		const sha = `${run}${hex}`.padEnd(64, "0");
		const book = (userId: string) => ({
			userId,
			bookId: `${tag}-${userId}`,
			originUserId: userId,
			originBookId: `${tag}-${userId}`,
			title: "Issue 1",
			author: null,
			content: null,
			wordCount: PAGES,
			wordPosition: 0,
			positionUnit: "page" as const,
			sourceSha256: sha,
			originalFormat: "cbz",
			updatedAt: now,
		});
		await db.insert(syncBooks).values([alice, bob, erin].map(book));
		// Keeps alice under the daily share limit the other tests use up.
		await db
			.update(socialCollectionShare)
			.set({ updatedAt: new Date(now.getTime() - 2 * 86_400_000) })
			.where(eq(socialCollectionShare.senderId, alice));
		const shareWith = async (recipientId: string) => {
			const entries = [{ title: "Issue 1", number: 1, sourceSha256: sha }];
			const { shareId, version } = await shareCollection(alice, {
				recipientId,
				collectionId: `${tag}-${run}`,
				name: tag,
				entries,
				confirmRights: true,
			});
			await respondToCollectionShare(recipientId, {
				shareId,
				action: "accept",
				version,
				copyCollectionId: `${tag}-copy-${recipientId}`,
			});
			await setCollectionRead(alice, { shareId, action: "invite" });
			await setCollectionRead(recipientId, { shareId, action: "join" });
			return { shareId, version };
		};
		return { withBob: await shareWith(bob), withErin: await shareWith(erin) };
	};

	test("a list read with two friends shares the place the sender reads with the first", async () => {
		const { withBob, withErin } = await listWithTwoFriends("two", "feed");
		const first = await startCollectionReadEntry(alice, { ...withBob, index: 0 });
		const [toBob] = await pendingInvites(first.buddyReadId);
		await respondToBuddyReadInvite(bob, toBob?.id ?? "", "accept");

		const second = await startCollectionReadEntry(erin, { ...withErin, index: 0 });
		expect(second.buddyReadId).toBe(first.buddyReadId);
		await respondToBuddyReadInvite(erin, second.inviteId ?? "", "accept");
		expect(await activeMembers(first.buddyReadId)).toEqual([alice, bob, erin].sort());
		expect((await getCollectionRead(erin, withErin.shareId)).next).toMatchObject({
			state: "together",
		});

		await setCollectionRead(erin, { shareId: withErin.shareId, action: "leave" });
		expect(await activeMembers(first.buddyReadId)).toEqual([alice, bob].sort());
		expect(await links(withBob.shareId)).toHaveLength(1);
	});

	test("a place the friend only joined with someone else is refused as busy", async () => {
		const { withBob, withErin } = await listWithTwoFriends("busy", "beef");
		const bobs = await startCollectionReadEntry(bob, { ...withBob, index: 0 });
		const [toAlice] = await pendingInvites(bobs.buddyReadId);
		await respondToBuddyReadInvite(alice, toAlice?.id ?? "", "accept");

		await expect(startCollectionReadEntry(alice, { ...withErin, index: 0 })).rejects.toMatchObject({
			code: "already_member",
		});
		await expect(startCollectionReadEntry(erin, { ...withErin, index: 0 })).rejects.toMatchObject({
			code: "partner_busy",
		});
		expect(await links(withErin.shareId)).toHaveLength(0);
		expect(await activeMembers(bobs.buddyReadId)).toEqual([alice, bob].sort());
	});

	test("a member the host removed from a place is not asked again", async () => {
		const { shareId, version } = await together(alice, bob, ["ab"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [invite] = await pendingInvites(buddyReadId);
		await respondToBuddyReadInvite(bob, invite?.id ?? "", "accept");
		await removeBuddyReadMember(alice, buddyReadId, bob);

		await expect(
			startCollectionReadEntry(bob, { shareId, index: 0, version }),
		).rejects.toMatchObject({ code: "unavailable" });
		expect(await pendingInvites(buddyReadId)).toHaveLength(0);
		expect(await activeMembers(buddyReadId)).toEqual([alice]);
	});

	test("an own buddy read of the book is used instead of a second one", async () => {
		const { shareId, version } = await together(alice, bob, ["ab"]);
		const first = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		await setCollectionRead(alice, { shareId, action: "leave" });
		expect(await activeMembers(first.buddyReadId)).toEqual([alice]);

		await setCollectionRead(alice, { shareId, action: "invite" });
		await setCollectionRead(bob, { shareId, action: "join" });
		const second = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		expect(second.buddyReadId).toBe(first.buddyReadId);
		expect(await pendingInvites(first.buddyReadId)).toHaveLength(1);
	});

	test("leaving ends the buddy reads the other started and keeps the own ones", async () => {
		const { shareId, version } = await together(alice, bob, ["ab", "ab", "ab"]);
		const hers = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		const [toBob] = await pendingInvites(hers.buddyReadId);
		await respondToBuddyReadInvite(bob, toBob?.id ?? "", "accept");
		const his = await startCollectionReadEntry(bob, { shareId, index: 1, version });
		const [toAlice] = await pendingInvites(his.buddyReadId);
		await respondToBuddyReadInvite(alice, toAlice?.id ?? "", "accept");
		const open = await startCollectionReadEntry(alice, { shareId, index: 2, version });
		expect(await pendingInvites(open.buddyReadId)).toHaveLength(1);

		await setCollectionRead(bob, { shareId, action: "leave" });

		expect(await activeMembers(hers.buddyReadId)).toEqual([alice]);
		expect(await activeMembers(his.buddyReadId)).toEqual([alice, bob].sort());
		expect(await pendingInvites(open.buddyReadId)).toHaveLength(0);
		expect(await links(shareId)).toHaveLength(0);
		await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
		await expect(getCollectionRead(bob, shareId)).rejects.toMatchObject(notFound);
		const sent = (await listCollectionShares(alice)).sent.find((s) => s.shareId === shareId);
		expect(sent?.state).toBe("accepted");
		expect(sent?.together).toBeUndefined();
		// The list itself is untouched, and a buddy read is still left the ordinary way.
		await leaveBuddyRead(alice, his.buddyReadId);
		expect(await activeMembers(his.buddyReadId)).toEqual([bob]);
	});

	test("the sender's stop and the recipient's leave of the list end it the same way", async () => {
		const stopped = await together(alice, bob, ["ab"]);
		const his = await startCollectionReadEntry(bob, {
			shareId: stopped.shareId,
			index: 0,
			version: stopped.version,
		});
		const [toAlice] = await pendingInvites(his.buddyReadId);
		await respondToBuddyReadInvite(alice, toAlice?.id ?? "", "accept");
		await revokeCollectionShare(alice, stopped.shareId);
		expect(await activeMembers(his.buddyReadId)).toEqual([bob]);
		expect(await links(stopped.shareId)).toHaveLength(0);
		await expect(getCollectionRead(bob, stopped.shareId)).rejects.toMatchObject(notFound);

		const left = await together(alice, bob, ["ab"]);
		const hers = await startCollectionReadEntry(alice, {
			shareId: left.shareId,
			index: 0,
			version: left.version,
		});
		const [toBob] = await pendingInvites(hers.buddyReadId);
		await respondToBuddyReadInvite(bob, toBob?.id ?? "", "accept");
		await respondToCollectionShare(bob, { shareId: left.shareId, action: "leave" });
		expect(await activeMembers(hers.buddyReadId)).toEqual([alice]);
		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, left.shareId));
		expect(row).toMatchObject({ readTogetherBy: null, readTogetherAt: null });
	});

	test("a restricted member sees nothing until the restriction is lifted", async () => {
		const { shareId, version } = await together(alice, erin, ["ab"]);
		for (const restricted of [alice, erin]) {
			const lift = await suspend(restricted);
			await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
			await expect(getCollectionRead(erin, shareId)).rejects.toMatchObject(notFound);
			await expect(
				startCollectionReadEntry(erin, { shareId, index: 0, version }),
			).rejects.toMatchObject(notFound);
			expect(
				(await listCollectionShares(erin)).received.find((s) => s.shareId === shareId)?.together,
			).toBeUndefined();
			await lift();
		}
		await expect(getCollectionRead(erin, shareId)).resolves.toMatchObject({ shareId });
	});

	test("a takedown of the list during a read ends it for both and leaves no place tied to it (LESE-331)", async () => {
		const { shareId, version, joined, asked } = await twoPlaces(alice, bob);
		const { id } = await createNotice(bob, {
			targetType: "shared_collection",
			targetUserId: alice,
			subjectId: shareId,
			reason: "illegal",
			text: "This list is not okay.",
		});
		await decideNotice({ noticeId: id, adminId: "admin", action: "take_down_collection" }, { ban });

		expect(await readTogetherOf(shareId)).toEqual({ by: null, at: null });
		expect(await links(shareId)).toHaveLength(0);
		expect(await pendingInvites(asked)).toHaveLength(0);
		for (const who of [alice, bob]) {
			await expect(getCollectionRead(who, shareId)).rejects.toMatchObject(notFound);
			await expect(
				startCollectionReadEntry(who, { shareId, index: 0, version }),
			).rejects.toMatchObject(notFound);
		}
		// Each place is read in the members' own books, which the takedown of a list leaves alone.
		expect(await activeMembers(joined)).toEqual([alice, bob].sort());
		expect(await activeMembers(asked)).toEqual([bob]);
	});

	test("a restriction of a member ends the read for both, and lifting it does not bring it back (LESE-331)", async () => {
		const { shareId, version, asked } = await twoPlaces(alice, erin);
		const { id } = await createNotice(alice, {
			targetType: "profile",
			targetUserId: erin,
			reason: "spam",
			text: "Sends junk shares.",
		});
		await decideNotice(
			{ noticeId: id, adminId: "admin", action: "suspend_sharing", duration: "7d", now },
			{ ban },
		);

		expect(await readTogetherOf(shareId)).toEqual({ by: null, at: null });
		expect(await links(shareId)).toHaveLength(0);
		expect(await pendingInvites(asked)).toHaveLength(0);
		await db.delete(socialRestriction).where(eq(socialRestriction.userId, erin));
		for (const who of [alice, erin]) {
			await expect(getCollectionRead(who, shareId)).rejects.toMatchObject(notFound);
			await expect(
				startCollectionReadEntry(who, { shareId, index: 0, version }),
			).rejects.toMatchObject(notFound);
		}
	});

	test("a removed friend sees nothing and keeps no tie to the list", async () => {
		const { shareId, version } = await together(alice, erin, ["ab"]);
		const { buddyReadId } = await startCollectionReadEntry(alice, { shareId, index: 0, version });
		await removeFriend(alice, erin);
		await expect(getCollectionRead(alice, shareId)).rejects.toMatchObject(notFound);
		await expect(getCollectionRead(erin, shareId)).rejects.toMatchObject(notFound);
		await expect(setCollectionRead(erin, { shareId, action: "invite" })).rejects.toMatchObject(
			notFound,
		);
		await expect(
			startCollectionReadEntry(erin, { shareId, index: 0, version }),
		).rejects.toMatchObject(notFound);
		expect(await links(shareId)).toHaveLength(0);
		expect(await pendingInvites(buddyReadId)).toHaveLength(0);
	});

	test("a blocked member sees nothing and keeps no tie to the list", async () => {
		const { shareId, version } = await together(carol, dave, ["ab"]);
		await expect(getCollectionRead(dave, shareId)).resolves.toMatchObject({ shareId });
		const { buddyReadId } = await startCollectionReadEntry(carol, { shareId, index: 0, version });
		await blockUser(carol, dave);
		expect(await links(shareId)).toHaveLength(0);
		expect(await pendingInvites(buddyReadId)).toHaveLength(0);
		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		expect(row).toMatchObject({ readTogetherBy: null, readTogetherAt: null });
		for (const who of [carol, dave]) {
			await expect(getCollectionRead(who, shareId)).rejects.toMatchObject(notFound);
			await expect(
				startCollectionReadEntry(who, { shareId, index: 0, version }),
			).rejects.toMatchObject(notFound);
			await expect(setCollectionRead(who, { shareId, action: "invite" })).rejects.toMatchObject(
				notFound,
			);
		}
	});
});
