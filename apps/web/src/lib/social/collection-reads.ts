import {
	COLLECTION_READ_SKIPPED_NAMED,
	type CollectionRead,
	type CollectionReadBody,
	type CollectionReadEntryState,
	type CollectionReadNext,
	type CollectionReadPlace,
	type CollectionReadStartBody,
	type CollectionReadState,
	type CollectionShareEntry,
	collectionReadTrack,
	collectionShareMatcher,
	hasRealProgress,
	isFinished,
	SHA256_HEX,
} from "@lesefluss/core";
import { and, asc, desc, eq, gt, inArray, isNotNull, or } from "drizzle-orm";
import { type DbExecutor, db, type Tx } from "~/db";
import {
	buddyRead,
	buddyReadInvite,
	buddyReadMember,
	type SocialCollectionShare,
	socialCollectionReadEntry,
	socialCollectionShare,
	syncBooks,
} from "~/db/schema";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import {
	createBuddyReadWithin,
	endMembership,
	inviteExpiryCutoff,
	inviteWithin,
	lockRead,
	settle,
	visibleTo,
} from "./buddy-reads";
import { canReceiveCollectionShare } from "./collection-share-items";
import { SocialError } from "./errors";
import { lockUsers } from "./friends";
import { deleteNotificationsForSubject } from "./inbox";
import { identityOf, loadSocialUsers } from "./relationship";

/** The newest books of an account that are matched against a list; more would only slow the track. */
const MATCHED_BOOKS_MAX = 5000;

type Parties = Pick<SocialCollectionShare, "id" | "senderId" | "recipientId">;

function partnerOf(share: Parties, userId: string): string {
	return share.senderId === userId ? share.recipientId : share.senderId;
}

function collectionReadStateOf(
	share: Pick<SocialCollectionShare, "readTogetherBy" | "readTogetherAt">,
	viewerId: string,
): CollectionReadState | undefined {
	if (share.readTogetherAt) return "active";
	if (!share.readTogetherBy) return undefined;
	return share.readTogetherBy === viewerId ? "invited_by_me" : "invited_by_them";
}

/**
 * The reading-together state as the share list shows it: a pending share shows
 * the sender's own ask, an accepted one only while both sides may still use it.
 * A declined share shows to its sender exactly like a pending one.
 */
export async function collectionReadStateFor(
	exec: DbExecutor,
	share: SocialCollectionShare,
	viewerId: string,
	now: Date,
): Promise<CollectionReadState | undefined> {
	if (share.status === "pending") return collectionReadStateOf(share, viewerId);
	if (share.status === "declined") {
		const asked = viewerId === share.senderId && share.readTogetherBy === viewerId;
		return asked ? "invited_by_me" : undefined;
	}
	if (!(await isOpen(exec, share, now))) return undefined;
	return collectionReadStateOf(share, viewerId);
}

type ReadList = { version: number; entries: CollectionShareEntry[] };
type OpenShare = SocialCollectionShare & { matchKey: string; list: ReadList };

/** The list the two read on: the version the recipient applied, never one they have not taken in. */
function readListOf(share: SocialCollectionShare): ReadList {
	return share.appliedList ?? { version: 0, entries: [] };
}

/** An accepted list both sides may still use: friends, no block, neither restricted from sharing. */
async function isOpen(
	exec: DbExecutor,
	share: SocialCollectionShare,
	now: Date,
): Promise<OpenShare | null> {
	if (share.status !== "accepted" || !share.matchKey || !share.entries) return null;
	if (!(await canReceiveCollectionShare(exec, share, now))) return null;
	if (await isSharingSuspended(share.recipientId, now, exec)) return null;
	return { ...share, matchKey: share.matchKey, list: readListOf(share) };
}

async function shareOfParty(
	exec: DbExecutor,
	userId: string,
	shareId: string,
): Promise<SocialCollectionShare | null> {
	const [share] = await exec
		.select()
		.from(socialCollectionShare)
		.where(
			and(
				eq(socialCollectionShare.id, shareId),
				or(
					eq(socialCollectionShare.senderId, userId),
					eq(socialCollectionShare.recipientId, userId),
				),
			),
		);
	return share ?? null;
}

/** Both users before the share row: the unfriend and block paths take them in that order. */
async function lockShareOfParty(
	tx: Tx,
	userId: string,
	shareId: string,
): Promise<SocialCollectionShare> {
	const found = await shareOfParty(tx, userId, shareId);
	if (!found) throw new SocialError("not_found");
	await lockUsers(tx, found.senderId, found.recipientId);
	const [share] = await tx
		.select()
		.from(socialCollectionShare)
		.where(eq(socialCollectionShare.id, shareId))
		.for("update");
	if (!share) throw new SocialError("not_found");
	return share;
}

/**
 * Ends the reading together of a list. A member who leaves also leaves the
 * buddy reads of its places they did not start; the ones they started stay
 * theirs as plain buddy reads. Without a leaver (the share itself ended) the
 * buddy reads only lose their tie to the list.
 */
export async function closeCollectionRead(
	tx: Tx,
	share: Parties,
	leaverId: string | null,
	now: Date,
): Promise<void> {
	const links = await tx
		.select()
		.from(socialCollectionReadEntry)
		.where(eq(socialCollectionReadEntry.shareId, share.id))
		.orderBy(asc(socialCollectionReadEntry.buddyReadId));
	const pair = [share.senderId, share.recipientId];
	for (const link of links) {
		const read = await lockRead(tx, link.buddyReadId);
		if (!read) continue;
		const cancelled = await tx
			.update(buddyReadInvite)
			.set({ status: "cancelled", resolvedAt: now })
			.where(
				and(
					eq(buddyReadInvite.buddyReadId, read.id),
					eq(buddyReadInvite.status, "pending"),
					inArray(buddyReadInvite.inviterId, pair),
					inArray(buddyReadInvite.inviteeId, pair),
				),
			)
			.returning({ id: buddyReadInvite.id });
		for (const { id } of cancelled) {
			await deleteNotificationsForSubject(tx, "buddy_read_invite", id);
		}
		if (!leaverId || link.startedBy === leaverId) continue;
		const state = await settle(tx, read, now);
		if (state?.current.some((m) => m.userId === leaverId)) {
			await endMembership(tx, state, leaverId, "left", now);
		}
	}
	await tx.delete(socialCollectionReadEntry).where(eq(socialCollectionReadEntry.shareId, share.id));
	await tx
		.update(socialCollectionShare)
		.set({ readTogetherBy: null, readTogetherAt: null })
		.where(eq(socialCollectionShare.id, share.id));
}

/**
 * A member restricted from sharing: every list they read together, or were asked
 * to, ends as if its share had ended, so lifting the restriction does not bring it back.
 */
export async function closeCollectionReadsOf(tx: Tx, userId: string, now: Date): Promise<void> {
	const shares = await tx
		.select({
			id: socialCollectionShare.id,
			senderId: socialCollectionShare.senderId,
			recipientId: socialCollectionShare.recipientId,
		})
		.from(socialCollectionShare)
		.where(
			and(
				or(
					eq(socialCollectionShare.senderId, userId),
					eq(socialCollectionShare.recipientId, userId),
				),
				or(
					isNotNull(socialCollectionShare.readTogetherBy),
					isNotNull(socialCollectionShare.readTogetherAt),
				),
			),
		)
		.orderBy(asc(socialCollectionShare.id));
	// Every partner in one sorted pass: locking pair by pair would take them out of order.
	await lockUsers(tx, ...shares.flatMap((s) => [s.senderId, s.recipientId]));
	for (const { id } of shares) {
		const share = await lockShareOfParty(tx, userId, id);
		if (share.readTogetherBy || share.readTogetherAt)
			await closeCollectionRead(tx, share, null, now);
	}
}

/**
 * Asks the other side to read the list together, agrees to it, or ends it.
 * Leaving works on any share the caller is part of, so nobody is held in one.
 */
export async function setCollectionRead(
	userId: string,
	body: CollectionReadBody,
	now = new Date(),
): Promise<void> {
	await db.transaction(async (tx) => {
		const share = await lockShareOfParty(tx, userId, body.shareId);
		if (body.action === "leave") {
			await closeCollectionRead(tx, share, userId, now);
			return;
		}
		if (!(await isOpen(tx, share, now))) throw new SocialError("not_found");
		if (share.readTogetherAt) return;
		if (share.readTogetherBy === partnerOf(share, userId)) {
			await tx
				.update(socialCollectionShare)
				.set({ readTogetherAt: now })
				.where(eq(socialCollectionShare.id, share.id));
			return;
		}
		if (body.action === "join") throw new SocialError("unavailable");
		await tx
			.update(socialCollectionShare)
			.set({ readTogetherBy: userId })
			.where(eq(socialCollectionShare.id, share.id));
	});
}

type HeldBook = {
	bookId: string;
	wordPosition: number;
	wordCount: number | null;
	positionUnit: string;
	finishedAt: Date | null;
	firstSittingAt: Date | null;
	/** Set for a book held through a place's buddy read: whether the member finished that read. */
	finishedInRead?: boolean;
};

const heldBookColumns = {
	bookId: syncBooks.bookId,
	wordPosition: syncBooks.wordPosition,
	wordCount: syncBooks.wordCount,
	positionUnit: syncBooks.positionUnit,
	finishedAt: syncBooks.finishedAt,
	firstSittingAt: syncBooks.firstSittingAt,
};

/**
 * A place's buddy read decides it, as the read's own finish rule does; an own
 * book counts as finished only from a finish since the two began the list, so a
 * list both read before starts again at its first place. Reading needs a real
 * sitting, as the feed's shelf does, on both sides so the two see one track.
 */
function entryStateOf(book: HeldBook | undefined, since: Date): CollectionReadEntryState {
	if (!book) return "missing";
	const finished =
		book.finishedInRead ??
		(isFinished(book) && book.finishedAt !== null && book.finishedAt >= since);
	if (finished) return "finished";
	return hasRealProgress(book) ? "reading" : "unread";
}

/** The user's own books by the digest the list carries for their file; the newest of a file wins. */
async function ownBooksByMatchKey(
	exec: DbExecutor,
	userId: string,
	share: OpenShare,
): Promise<Map<string, HeldBook>> {
	const wanted = new Set(share.list.entries.flatMap((e) => (e.matchKey ? [e.matchKey] : [])));
	const out = new Map<string, HeldBook>();
	if (wanted.size === 0) return out;
	const rows = await exec
		.select({ ...heldBookColumns, sourceSha256: syncBooks.sourceSha256 })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.deleted, false),
				isNotNull(syncBooks.sourceSha256),
			),
		)
		.orderBy(desc(syncBooks.updatedAt), asc(syncBooks.bookId))
		.limit(MATCHED_BOOKS_MAX);
	const digest = await collectionShareMatcher(share.matchKey);
	for (const { sourceSha256, ...book } of rows) {
		const sha256 = sourceSha256?.toLowerCase();
		if (!sha256 || !SHA256_HEX.test(sha256)) continue;
		const key = await digest(sha256);
		if (wanted.has(key) && !out.has(key)) out.set(key, book);
	}
	return out;
}

type LinkedRead = {
	buddyReadId: string;
	/** The current members among the two, with the book each reads it in. */
	books: Map<string, HeldBook>;
	/** Pending invites among the two, by invitee. */
	invites: Map<string, string>;
};

/** The running buddy reads of the list's places, by the place's digest; the newest of a place wins. */
async function linkedReads(
	exec: DbExecutor,
	share: Parties,
	now: Date,
): Promise<Map<string, LinkedRead>> {
	const links = await exec
		.select({
			buddyReadId: socialCollectionReadEntry.buddyReadId,
			matchKey: socialCollectionReadEntry.matchKey,
		})
		.from(socialCollectionReadEntry)
		.innerJoin(buddyRead, eq(buddyRead.id, socialCollectionReadEntry.buddyReadId))
		.where(
			and(eq(socialCollectionReadEntry.shareId, share.id), eq(buddyRead.status, "in_progress")),
		)
		.orderBy(desc(buddyRead.createdAt), asc(buddyRead.id));
	const out = new Map<string, LinkedRead>();
	const byRead = new Map<string, LinkedRead>();
	for (const link of links) {
		if (out.has(link.matchKey)) continue;
		const read = { buddyReadId: link.buddyReadId, books: new Map(), invites: new Map() };
		out.set(link.matchKey, read);
		byRead.set(link.buddyReadId, read);
	}
	if (byRead.size === 0) return out;
	const readIds = [...byRead.keys()];
	const pair = [share.senderId, share.recipientId];
	const members = await exec
		.select({
			buddyReadId: buddyReadMember.buddyReadId,
			userId: buddyReadMember.userId,
			memberFinishedAt: buddyReadMember.finishedAt,
			...heldBookColumns,
		})
		.from(buddyReadMember)
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, buddyReadMember.userId),
				eq(syncBooks.bookId, buddyReadMember.bookId),
				eq(syncBooks.deleted, false),
			),
		)
		.where(
			and(
				inArray(buddyReadMember.buddyReadId, readIds),
				inArray(buddyReadMember.userId, pair),
				eq(buddyReadMember.state, "active"),
			),
		);
	for (const { buddyReadId, userId, memberFinishedAt, ...book } of members) {
		byRead
			.get(buddyReadId)
			?.books.set(userId, { ...book, finishedInRead: memberFinishedAt !== null });
	}
	const invites = await exec
		.select({
			id: buddyReadInvite.id,
			buddyReadId: buddyReadInvite.buddyReadId,
			inviteeId: buddyReadInvite.inviteeId,
		})
		.from(buddyReadInvite)
		.where(
			and(
				inArray(buddyReadInvite.buddyReadId, readIds),
				eq(buddyReadInvite.status, "pending"),
				inArray(buddyReadInvite.inviterId, pair),
				inArray(buddyReadInvite.inviteeId, pair),
				gt(buddyReadInvite.createdAt, inviteExpiryCutoff(now)),
			),
		);
	for (const invite of invites) {
		byRead.get(invite.buddyReadId)?.invites.set(invite.inviteeId, invite.id);
	}
	return out;
}

/**
 * The books the two read the finished buddy reads of the list's places in, by
 * the place's digest; a joiner may have read it in a copy that carries no digest.
 */
async function finishedReadBooks(
	exec: DbExecutor,
	share: Parties,
): Promise<Map<string, Map<string, HeldBook>>> {
	const rows = await exec
		.select({
			matchKey: socialCollectionReadEntry.matchKey,
			userId: buddyReadMember.userId,
			...heldBookColumns,
		})
		.from(socialCollectionReadEntry)
		.innerJoin(buddyRead, eq(buddyRead.id, socialCollectionReadEntry.buddyReadId))
		.innerJoin(buddyReadMember, eq(buddyReadMember.buddyReadId, buddyRead.id))
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, buddyReadMember.userId),
				eq(syncBooks.bookId, buddyReadMember.bookId),
				eq(syncBooks.deleted, false),
			),
		)
		.where(
			and(
				eq(socialCollectionReadEntry.shareId, share.id),
				eq(buddyRead.status, "finished"),
				inArray(buddyReadMember.userId, [share.senderId, share.recipientId]),
				eq(buddyReadMember.state, "active"),
			),
		)
		.orderBy(desc(buddyRead.createdAt), asc(buddyRead.id));
	const out = new Map<string, Map<string, HeldBook>>();
	for (const { matchKey, userId, ...book } of rows) {
		const books = out.get(matchKey) ?? new Map<string, HeldBook>();
		if (!books.has(userId)) books.set(userId, { ...book, finishedInRead: true });
		out.set(matchKey, books);
	}
	return out;
}

type Holdings = {
	linked: Map<string, LinkedRead>;
	/** Each side's book per place of the list; a book joined through a place's buddy read counts. */
	bookAt: (userId: string, entry: CollectionShareEntry) => HeldBook | undefined;
};

async function loadHoldings(exec: DbExecutor, share: OpenShare, now: Date): Promise<Holdings> {
	const [linked, finished, ofSender, ofRecipient] = await Promise.all([
		linkedReads(exec, share, now),
		finishedReadBooks(exec, share),
		ownBooksByMatchKey(exec, share.senderId, share),
		ownBooksByMatchKey(exec, share.recipientId, share),
	]);
	const own = new Map([
		[share.senderId, ofSender],
		[share.recipientId, ofRecipient],
	]);
	return {
		linked,
		bookAt: (userId, entry) => {
			if (!entry.matchKey) return undefined;
			return (
				linked.get(entry.matchKey)?.books.get(userId) ??
				finished.get(entry.matchKey)?.get(userId) ??
				own.get(userId)?.get(entry.matchKey)
			);
		},
	};
}

function nextOf(
	place: CollectionReadPlace,
	entry: CollectionShareEntry,
	holdings: Holdings,
	viewerId: string,
	partnerId: string,
	since: Date,
): CollectionReadNext {
	const mine = holdings.bookAt(viewerId, entry);
	const theirs = holdings.bookAt(partnerId, entry);
	const read = entry.matchKey ? holdings.linked.get(entry.matchKey) : undefined;
	const iAmIn = read?.books.has(viewerId) ?? false;
	const theyAreIn = read?.books.has(partnerId) ?? false;
	const inviteId = read?.invites.get(viewerId) ?? null;
	let state: CollectionReadNext["state"];
	if (iAmIn && theyAreIn) state = "together";
	else if (iAmIn) state = read?.invites.has(partnerId) ? "invited" : "start";
	else if (theyAreIn) state = "join";
	else state = mine ? "start" : "theirs";
	return {
		place,
		state,
		mine: entryStateOf(mine, since),
		theirs: entryStateOf(theirs, since),
		buddyReadId: read && (iAmIn || theyAreIn) ? read.buddyReadId : null,
		inviteId: state === "join" ? inviteId : null,
		bookId: mine?.bookId ?? null,
	};
}

/**
 * Where the two are in the list they read together. Only for the two of them
 * and only while the read runs; every other case answers `not_found`, so a
 * blocked, restricted or removed member learns nothing from the difference.
 */
export async function getCollectionRead(
	userId: string,
	shareId: string,
	now = new Date(),
): Promise<CollectionRead> {
	const found = await shareOfParty(db, userId, shareId);
	const share = found && (await isOpen(db, found, now));
	const since = share?.readTogetherAt;
	if (!share || !since) throw new SocialError("not_found");
	const partnerId = partnerOf(share, userId);
	const users = await loadSocialUsers(db, [userId, partnerId]);
	const me = users.get(userId);
	const partner = users.get(partnerId);
	if (!me || !partner || !(await visibleTo(db, userId, users, now)).has(partnerId)) {
		throw new SocialError("not_found");
	}
	const holdings = await loadHoldings(db, share, now);
	const { entries } = share.list;
	const places: CollectionReadPlace[] = entries.map((e, index) => ({
		index,
		number: e.number,
		title: e.title,
	}));
	const steps = entries.map((entry) => ({
		mine: entryStateOf(holdings.bookAt(userId, entry), since),
		theirs: entryStateOf(holdings.bookAt(partnerId, entry), since),
	}));
	const track = collectionReadTrack(steps);
	const placeAt = (index: number | null) => (index === null ? null : (places[index] ?? null));
	const viewerBookAt = (index: number | null) => {
		const entry = index === null ? undefined : entries[index];
		return (entry && holdings.bookAt(userId, entry)?.bookId) ?? null;
	};
	const nextPlace = placeAt(track.next);
	const nextEntry = track.next === null ? undefined : entries[track.next];
	return {
		shareId: share.id,
		version: share.list.version,
		entryCount: entries.length,
		members: [
			{
				identity: identityOf(me),
				isSelf: true,
				current: placeAt(track.mine),
				finishedCount: steps.filter((s) => s.mine === "finished").length,
				viewerBookId: viewerBookAt(track.mine),
			},
			{
				identity: identityOf(partner),
				isSelf: false,
				current: placeAt(track.theirs),
				finishedCount: steps.filter((s) => s.theirs === "finished").length,
				viewerBookId: viewerBookAt(track.theirs),
			},
		],
		lastShared: placeAt(track.lastShared),
		next:
			nextPlace && nextEntry
				? nextOf(nextPlace, nextEntry, holdings, userId, partnerId, since)
				: null,
		skipped: track.skipped.slice(0, COLLECTION_READ_SKIPPED_NAMED).flatMap((i) => placeAt(i) ?? []),
		skippedCount: track.skipped.length,
	};
}

async function hostedReadOf(
	tx: Tx,
	hostId: string,
	share: OpenShare,
	matchKey: string,
): Promise<string | null> {
	const book = (await ownBooksByMatchKey(tx, hostId, share)).get(matchKey);
	if (!book) return null;
	const [read] = await tx
		.select({ id: buddyRead.id })
		.from(buddyRead)
		.innerJoin(buddyReadMember, eq(buddyReadMember.buddyReadId, buddyRead.id))
		.innerJoin(socialCollectionReadEntry, eq(socialCollectionReadEntry.buddyReadId, buddyRead.id))
		.where(
			and(
				eq(buddyRead.status, "in_progress"),
				eq(buddyRead.hostId, hostId),
				eq(buddyReadMember.userId, hostId),
				eq(buddyReadMember.bookId, book.bookId),
				eq(buddyReadMember.state, "active"),
			),
		)
		.orderBy(asc(buddyRead.createdAt), asc(buddyRead.id))
		.limit(1);
	return read?.id ?? null;
}

async function readsPlace(
	tx: Tx,
	userId: string,
	share: OpenShare,
	matchKey: string,
): Promise<boolean> {
	const book = (await ownBooksByMatchKey(tx, userId, share)).get(matchKey);
	if (!book) return false;
	const [read] = await tx
		.select({ id: buddyRead.id })
		.from(buddyRead)
		.innerJoin(buddyReadMember, eq(buddyReadMember.buddyReadId, buddyRead.id))
		.where(
			and(
				eq(buddyRead.status, "in_progress"),
				eq(buddyReadMember.userId, userId),
				eq(buddyReadMember.bookId, book.bookId),
				eq(buddyReadMember.state, "active"),
			),
		)
		.limit(1);
	return !!read;
}

async function linkRead(
	tx: Tx,
	share: Parties,
	buddyReadId: string,
	matchKey: string,
	startedBy: string,
	now: Date,
): Promise<void> {
	await tx
		.insert(socialCollectionReadEntry)
		.values({ buddyReadId, shareId: share.id, matchKey, startedBy, createdAt: now });
}

/**
 * Starts the buddy read of one place of the list, with the other invited: a
 * plain per-book buddy read tied to the place. It never waits for the other and
 * closes nothing; `inviteId` is set when the other already started it and the
 * caller only has to join.
 */
export async function startCollectionReadEntry(
	userId: string,
	body: CollectionReadStartBody,
	now = new Date(),
): Promise<{ buddyReadId: string; inviteId: string | null }> {
	return db.transaction(async (tx) => {
		const locked = await lockShareOfParty(tx, userId, body.shareId);
		const share = await isOpen(tx, locked, now);
		if (!share?.readTogetherAt) throw new SocialError("not_found");
		const entry = body.version === share.list.version ? share.list.entries[body.index] : undefined;
		if (!entry) throw new SocialError("unavailable");
		const matchKey = entry.matchKey;
		if (!matchKey) throw new SocialError("not_shareable");
		const partnerId = partnerOf(share, userId);
		const inviteAsMember = async (readId: string): Promise<boolean> => {
			const read = await lockRead(tx, readId);
			const state = read && (await settle(tx, read, now));
			if (!state || state.takenDown || state.read.status !== "in_progress") return false;
			if (!state.current.some((m) => m.userId === userId)) return false;
			if (state.current.some((m) => m.userId === partnerId)) return true;
			if (state.hostId !== userId) throw new SocialError("already_member");
			if (await isSharingSuspended(userId, now, tx)) throw new SocialError("suspended");
			await inviteWithin(tx, state, userId, [partnerId], now);
			return true;
		};

		// The other started the place and the caller's invite lapsed or was turned down:
		// they agreed to read the list together, so the place asks the caller again.
		const inviteAgain = async (readId: string): Promise<string> => {
			const read = await lockRead(tx, readId);
			const state = read && (await settle(tx, read, now));
			if (!state || state.takenDown || state.read.status !== "in_progress") {
				throw new SocialError("unavailable");
			}
			// Only the host may invite, and a host's removal stands.
			if (state.hostId !== partnerId) throw new SocialError("unavailable");
			const [removed] = await tx
				.select({ userId: buddyReadMember.userId })
				.from(buddyReadMember)
				.where(
					and(
						eq(buddyReadMember.buddyReadId, readId),
						eq(buddyReadMember.userId, userId),
						eq(buddyReadMember.state, "removed"),
					),
				);
			if (removed) throw new SocialError("unavailable");
			if (await isSharingSuspended(partnerId, now, tx)) throw new SocialError("unavailable");
			await inviteWithin(tx, state, partnerId, [userId], now);
			const [invite] = await tx
				.select({ id: buddyReadInvite.id })
				.from(buddyReadInvite)
				.where(
					and(
						eq(buddyReadInvite.buddyReadId, readId),
						eq(buddyReadInvite.inviteeId, userId),
						eq(buddyReadInvite.status, "pending"),
					),
				)
				.orderBy(desc(buddyReadInvite.createdAt))
				.limit(1);
			if (!invite) throw new SocialError("unavailable");
			return invite.id;
		};

		const linked = (await linkedReads(tx, share, now)).get(matchKey);
		if (linked) {
			if (await inviteAsMember(linked.buddyReadId)) {
				return { buddyReadId: linked.buddyReadId, inviteId: null };
			}
			if (linked.books.has(partnerId)) {
				const inviteId = linked.invites.get(userId) ?? (await inviteAgain(linked.buddyReadId));
				return { buddyReadId: linked.buddyReadId, inviteId };
			}
			// Neither of the two reads it any more: the place is free for a new buddy read.
			await tx
				.delete(socialCollectionReadEntry)
				.where(
					and(
						eq(socialCollectionReadEntry.shareId, share.id),
						eq(socialCollectionReadEntry.buddyReadId, linked.buddyReadId),
					),
				);
		}

		const book = (await ownBooksByMatchKey(tx, userId, share)).get(matchKey);
		if (!book) throw new SocialError("not_shareable");
		const [running] = await tx
			.select({ id: buddyRead.id })
			.from(buddyRead)
			.innerJoin(buddyReadMember, eq(buddyReadMember.buddyReadId, buddyRead.id))
			.where(
				and(
					eq(buddyRead.status, "in_progress"),
					eq(buddyReadMember.userId, userId),
					eq(buddyReadMember.bookId, book.bookId),
					eq(buddyReadMember.state, "active"),
				),
			)
			.orderBy(asc(buddyRead.createdAt), asc(buddyRead.id))
			.limit(1);
		if (running) {
			const [taken] = await tx
				.select({ shareId: socialCollectionReadEntry.shareId })
				.from(socialCollectionReadEntry)
				.where(
					and(
						eq(socialCollectionReadEntry.shareId, share.id),
						eq(socialCollectionReadEntry.buddyReadId, running.id),
					),
				);
			if (taken) throw new SocialError("already_member");
			if (await inviteAsMember(running.id)) {
				await linkRead(tx, share, running.id, matchKey, userId, now);
				return { buddyReadId: running.id, inviteId: null };
			}
		}
		// The partner may already host this place in a list read with another friend.
		const theirs = await hostedReadOf(tx, partnerId, share, matchKey);
		if (theirs) {
			const inviteId = await inviteAgain(theirs);
			await linkRead(tx, share, theirs, matchKey, partnerId, now);
			return { buddyReadId: theirs, inviteId };
		}
		// A read the partner only joined is not theirs to invite into, and they can't join a second one.
		if (await readsPlace(tx, partnerId, share, matchKey)) throw new SocialError("partner_busy");
		const { buddyReadId } = await createBuddyReadWithin(
			tx,
			userId,
			{ bookId: book.bookId, inviteeIds: [partnerId] },
			now,
		);
		await linkRead(tx, share, buddyReadId, matchKey, userId, now);
		return { buddyReadId, inviteId: null };
	});
}
