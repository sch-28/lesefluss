import { randomBytes } from "node:crypto";
import {
	COLLECTION_SHARE_REMOVED_RECENT_DAYS,
	type CollectionReadState,
	type CollectionShareBody,
	type CollectionShareEntry,
	type CollectionShareRespondBody,
	type CollectionShareSnapshot,
	type CollectionShares,
	collectionShareMatcher,
	SHA256_HEX,
	SHARE_DAILY_LIMIT,
	SHARE_TTL_DAYS,
} from "@lesefluss/core";
import {
	and,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	ne,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type DbExecutor, db, type Tx } from "~/db";
import {
	type SocialCollectionShare,
	type StoredCollectionShareEntry,
	socialCollectionShare,
	socialCollectionTakedown,
	socialShareConsent,
	syncBooks,
	syncCollectionBooks,
	syncCollectionEntries,
	syncCollections,
} from "~/db/schema";
import { isUniqueViolation } from "~/lib/db-errors";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import { closeCollectionRead, collectionReadStateFor } from "./collection-reads";
import { canReceiveCollectionShare as canReceive } from "./collection-share-items";
import { SocialError } from "./errors";
import { createNotification, deleteNotificationsForSubject, markSubjectRead } from "./inbox";
import { areFriends, identityOf, isSociallyVisible, loadSocialUsers } from "./relationship";

const DAY_MS = 86_400_000;

export const COLLECTION_SHARE_REMOVED_TEXT =
	"A list that was shared with you was removed following a notice. It is deleted from your library on the next sync.";

/** A place's storage, copied field by field so nothing else of the entry is kept. */
function storageOf(
	entry: Pick<CollectionShareEntry, "storage">,
): Pick<CollectionShareEntry, "storage"> {
	return entry.storage
		? { storage: { connectorId: entry.storage.connectorId, path: entry.storage.path } }
		: {};
}

/** A place the device sent without a hash takes the one already on the server; the rest wait for it. */
async function digestEntries(
	exec: DbExecutor,
	senderId: string,
	key: string,
	entries: CollectionShareBody["entries"],
): Promise<StoredCollectionShareEntry[]> {
	const digest = await collectionShareMatcher(key);
	const serverSha = await serverHashesOf(
		exec,
		senderId,
		entries.flatMap((e) => (!e.sourceSha256 && e.bookId ? [e.bookId] : [])),
	);
	const out: StoredCollectionShareEntry[] = [];
	for (const entry of entries) {
		const sha = entry.sourceSha256 || (entry.bookId ? serverSha.get(entry.bookId) : undefined);
		out.push({
			title: entry.title,
			number: entry.number ?? null,
			matchKey: sha ? await digest(sha) : null,
			...storageOf(entry),
			...(!sha && entry.bookId ? { waitingBookId: entry.bookId } : {}),
		});
	}
	return out;
}

/**
 * The sender's file hashes of these books on the server, lowercase. Only a
 * live book's hash keys a place.
 */
async function serverHashesOf(
	exec: DbExecutor,
	senderId: string,
	bookIds: readonly string[],
): Promise<Map<string, string>> {
	if (bookIds.length === 0) return new Map();
	const hashed = await exec
		.select({ bookId: syncBooks.bookId, sourceSha256: syncBooks.sourceSha256 })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, senderId),
				inArray(syncBooks.bookId, [...bookIds]),
				eq(syncBooks.deleted, false),
				isNotNull(syncBooks.sourceSha256),
			),
		);
	return new Map(
		hashed.flatMap((b) =>
			b.sourceSha256 && SHA256_HEX.test(b.sourceSha256.toLowerCase())
				? [[b.bookId, b.sourceSha256.toLowerCase()] as const]
				: [],
		),
	);
}

const waitsOn = (column: SQL | AnyPgColumn, bookIds: readonly string[]) =>
	sql`exists (select 1 from jsonb_array_elements(coalesce(${column}, '[]'::jsonb)) as e where e->>'waitingBookId' = any(${sql.param([...bookIds])}::text[]))`;

const waitingShares = (senderId: string, bookIds: readonly string[]) =>
	and(
		eq(socialCollectionShare.senderId, senderId),
		inArray(socialCollectionShare.status, ["pending", "accepted"]),
		isNotNull(socialCollectionShare.matchKey),
		or(
			waitsOn(socialCollectionShare.entries, bookIds),
			waitsOn(sql`${socialCollectionShare.appliedList}->'entries'`, bookIds),
		),
	);

/**
 * Keys the places of the sender's open shares that wait on these books, once
 * their file hash is on the server: friends' copies then link up without a new
 * version of the list. A place whose book was deleted stops waiting. Its own
 * short transaction, after the sync push committed.
 *
 * Asks whether any open share waits on the pushed books before it locks, not
 * whether their hash is new: a keying that failed or raced a first share is
 * then made good by the book's next push.
 */
export async function keyWaitingShareEntries(
	senderId: string,
	{ hashed, deleted }: { hashed: readonly string[]; deleted: readonly string[] },
): Promise<void> {
	const pushed = [...new Set([...hashed, ...deleted])];
	if (pushed.length === 0) return;
	const waiting = await db
		.select({ id: socialCollectionShare.id })
		.from(socialCollectionShare)
		.where(waitingShares(senderId, pushed))
		.limit(1);
	if (waiting.length === 0) return;
	await db.transaction(async (tx) => {
		const shaOf = await serverHashesOf(tx, senderId, hashed);
		const gone =
			deleted.length === 0
				? new Set<string>()
				: new Set(
						(
							await tx
								.select({ bookId: syncBooks.bookId })
								.from(syncBooks)
								.where(
									and(
										eq(syncBooks.userId, senderId),
										inArray(syncBooks.bookId, [...deleted]),
										eq(syncBooks.deleted, true),
									),
								)
						).map((b) => b.bookId),
					);
		const keyedIds = [...shaOf.keys(), ...gone];
		if (keyedIds.length === 0) return;
		const shares = await tx
			.select({
				id: socialCollectionShare.id,
				matchKey: socialCollectionShare.matchKey,
				entries: socialCollectionShare.entries,
				appliedList: socialCollectionShare.appliedList,
			})
			.from(socialCollectionShare)
			.where(waitingShares(senderId, keyedIds))
			// In id order, so two pushes of one sender never lock the same rows crosswise.
			.orderBy(socialCollectionShare.id)
			// A re-share, an answer or an end committed meanwhile would otherwise be written over.
			.for("update");
		for (const share of shares) {
			if (!share.matchKey) continue;
			const digest = await collectionShareMatcher(share.matchKey);
			const keyed = async (entries: StoredCollectionShareEntry[]) => {
				let changed = false;
				const out: StoredCollectionShareEntry[] = [];
				for (const entry of entries) {
					const waitingOn = entry.waitingBookId;
					const sha = waitingOn ? shaOf.get(waitingOn) : undefined;
					if (!sha && !(waitingOn && gone.has(waitingOn))) {
						out.push(entry);
						continue;
					}
					const { waitingBookId: _, ...rest } = entry;
					out.push(sha ? { ...rest, matchKey: await digest(sha) } : rest);
					changed = true;
				}
				return changed ? out : null;
			};
			const entries = share.entries ? await keyed(share.entries) : null;
			const applied = share.appliedList ? await keyed(share.appliedList.entries) : null;
			if (!entries && !applied) continue;
			// updatedAt stays: it counts against the sender's daily share limit.
			await tx
				.update(socialCollectionShare)
				.set({
					...(entries ? { entries } : {}),
					...(applied && share.appliedList
						? { appliedList: { ...share.appliedList, entries: applied } }
						: {}),
				})
				.where(eq(socialCollectionShare.id, share.id));
		}
	});
}

async function isCollectionTakenDown(
	exec: DbExecutor,
	senderId: string,
	collectionId: string,
): Promise<boolean> {
	const rows = await exec
		.select({ id: socialCollectionTakedown.id })
		.from(socialCollectionTakedown)
		.where(
			and(
				eq(socialCollectionTakedown.senderId, senderId),
				eq(socialCollectionTakedown.collectionId, collectionId),
			),
		)
		.limit(1);
	return rows.length > 0;
}

async function deleteShareNotifications(tx: Tx, shareId: string): Promise<void> {
	await deleteNotificationsForSubject(tx, "collection_share_received", shareId);
	await deleteNotificationsForSubject(tx, "collection_share_updated", shareId);
}

/**
 * Shares the list with one friend, or replaces the list of a share that
 * already exists: the recipient's copy keeps its older version until they apply
 * the new one. The body is the list; a place sent without a hash takes the sender's own from the server.
 */
export async function shareCollection(
	senderId: string,
	body: CollectionShareBody,
	now = new Date(),
): Promise<{ shareId: string; version: number }> {
	try {
		return await writeShare(senderId, body, now);
	} catch (err) {
		// A first share of the same list to the same friend committed while this one ran.
		if (!isUniqueViolation(err)) throw err;
		const [raced] = await db
			.select({ shareId: socialCollectionShare.id, version: socialCollectionShare.version })
			.from(socialCollectionShare)
			.where(
				and(
					eq(socialCollectionShare.senderId, senderId),
					eq(socialCollectionShare.recipientId, body.recipientId),
					eq(socialCollectionShare.collectionId, body.collectionId),
				),
			);
		if (!raced) throw err;
		return raced;
	}
}

function writeShare(
	senderId: string,
	body: CollectionShareBody,
	now: Date,
): Promise<{ shareId: string; version: number }> {
	return db.transaction(async (tx) => {
		if (!(await areFriends(tx, senderId, body.recipientId, now))) {
			throw new SocialError("not_found");
		}
		if (await isSharingSuspended(senderId, now, tx)) throw new SocialError("suspended");
		if (await isCollectionTakenDown(tx, senderId, body.collectionId)) {
			throw new SocialError("not_shareable");
		}
		const [existing] = await tx
			.select()
			.from(socialCollectionShare)
			.where(
				and(
					eq(socialCollectionShare.senderId, senderId),
					eq(socialCollectionShare.recipientId, body.recipientId),
					eq(socialCollectionShare.collectionId, body.collectionId),
				),
			)
			.for("update");
		const isRecentlyDeclined =
			existing &&
			(existing.status === "declined" || existing.status === "closed") &&
			existing.resolvedAt &&
			existing.resolvedAt.getTime() > now.getTime() - SHARE_TTL_DAYS * DAY_MS;
		const [recent] = await tx
			.select({ n: count() })
			.from(socialCollectionShare)
			.where(
				and(
					eq(socialCollectionShare.senderId, senderId),
					gt(socialCollectionShare.updatedAt, new Date(now.getTime() - DAY_MS)),
					existing ? ne(socialCollectionShare.id, existing.id) : undefined,
				),
			);
		if ((recent?.n ?? 0) >= SHARE_DAILY_LIMIT) throw new SocialError("limit_reached");
		const [consent] = await tx
			.select({ userId: socialShareConsent.userId })
			.from(socialShareConsent)
			.where(eq(socialShareConsent.userId, senderId));
		if (!consent) {
			if (!body.confirmRights) throw new SocialError("consent_required");
			await tx.insert(socialShareConsent).values({ userId: senderId, confirmedAt: now });
		}

		if (existing && isRecentlyDeclined) {
			// The sender must not learn of the decline: this answers like an update of
			// an unanswered share, and the friend is not asked again.
			const version = existing.version + 1;
			await tx
				.update(socialCollectionShare)
				.set({
					status: "declined",
					version,
					updatedAt: now,
					...(body.readTogether ? { readTogetherBy: senderId } : {}),
				})
				.where(eq(socialCollectionShare.id, existing.id));
			return { shareId: existing.id, version };
		}

		const isUpdate = existing?.status === "accepted" || existing?.status === "pending";
		const key = (isUpdate ? existing.matchKey : null) ?? randomBytes(32).toString("hex");
		const list = {
			name: body.name,
			matchKey: key,
			entries: await digestEntries(tx, senderId, key, body.entries),
			entryCount: body.entries.length,
			updatedAt: now,
		};
		if (!existing) {
			const [share] = await tx
				.insert(socialCollectionShare)
				.values({
					senderId,
					recipientId: body.recipientId,
					collectionId: body.collectionId,
					...list,
					readTogetherBy: body.readTogether ? senderId : null,
					createdAt: now,
				})
				.returning({ id: socialCollectionShare.id });
			if (!share) throw new Error("collection share insert returned nothing");
			await notifyRecipient(tx, senderId, body.recipientId, share.id, "received", now);
			return { shareId: share.id, version: 1 };
		}
		const version = existing.version + 1;
		const asks = body.readTogether && !existing.readTogetherAt;
		const theyAsked =
			existing.status === "accepted" && existing.readTogetherBy === body.recipientId;
		await tx
			.update(socialCollectionShare)
			.set(
				isUpdate
					? {
							...list,
							version,
							...(asks ? (theyAsked ? { readTogetherAt: now } : { readTogetherBy: senderId }) : {}),
						}
					: {
							...list,
							version,
							readTogetherBy: body.readTogether ? senderId : null,
							readTogetherAt: null,
							status: "pending",
							appliedVersion: null,
							appliedList: null,
							copyCollectionId: null,
							formerCopyIds: copyIdsOf(existing).slice(-FORMER_COPIES_MAX),
							resolvedAt: null,
						},
			)
			.where(eq(socialCollectionShare.id, existing.id));
		if (existing.status === "accepted") {
			await notifyRecipient(tx, senderId, body.recipientId, existing.id, "updated", now);
		} else if (!isUpdate) {
			await notifyRecipient(tx, senderId, body.recipientId, existing.id, "received", now);
		}
		return { shareId: existing.id, version };
	});
}

const FORMER_COPIES_MAX = 20;

/** Only the current version's entries are kept, so an older one applied leaves no list to read on. */
function appliedListOf(share: SocialCollectionShare, version: number) {
	return version === share.version && share.entries ? { version, entries: share.entries } : null;
}

function copyIdsOf(share: SocialCollectionShare): string[] {
	return [
		...new Set([
			...share.formerCopyIds,
			...(share.copyCollectionId ? [share.copyCollectionId] : []),
		]),
	];
}

async function notifyRecipient(
	tx: Tx,
	senderId: string,
	recipientId: string,
	shareId: string,
	what: "received" | "updated",
	now: Date,
): Promise<void> {
	await createNotification(
		tx,
		{
			recipientId,
			actorId: senderId,
			type: what === "received" ? "collection_share_received" : "collection_share_updated",
			subjectId: shareId,
		},
		now,
	);
}

function togetherField(together: CollectionReadState | undefined): {
	together?: CollectionReadState;
} {
	return together ? { together } : {};
}

/** The sender's open shares and the copies the user holds from others. */
export async function listCollectionShares(
	userId: string,
	now = new Date(),
): Promise<CollectionShares> {
	const rows = await db
		.select()
		.from(socialCollectionShare)
		.where(
			or(
				and(
					eq(socialCollectionShare.senderId, userId),
					inArray(socialCollectionShare.status, ["pending", "accepted", "declined"]),
				),
				and(
					eq(socialCollectionShare.recipientId, userId),
					inArray(socialCollectionShare.status, ["accepted", "taken_down"]),
					isNotNull(socialCollectionShare.copyCollectionId),
				),
			),
		)
		.orderBy(socialCollectionShare.createdAt);
	const users = await loadSocialUsers(
		db,
		rows.map((r) => (r.senderId === userId ? r.recipientId : r.senderId)),
	);
	const out: CollectionShares = { sent: [], received: [] };
	for (const row of rows) {
		if (row.senderId === userId) {
			const recipient = users.get(row.recipientId);
			if (!recipient || !isSociallyVisible(recipient, now)) continue;
			out.sent.push({
				shareId: row.id,
				collectionId: row.collectionId,
				recipient: identityOf(recipient),
				state: row.status === "accepted" ? "accepted" : "pending",
				version: row.version,
				updatedAt: row.updatedAt.getTime(),
				...togetherField(await collectionReadStateFor(db, row, userId, now)),
			});
			continue;
		}
		if (!row.copyCollectionId) continue;
		const sender = users.get(row.senderId);
		const open = row.status === "accepted" && (await canReceive(db, row, now));
		out.received.push({
			shareId: row.id,
			sender: open && sender ? identityOf(sender) : null,
			state: row.status === "taken_down" ? "removed" : "accepted",
			copyCollectionId: row.copyCollectionId,
			updatedAt: row.updatedAt.getTime(),
			updateAvailable: open && row.version > (row.appliedVersion ?? 0),
			...togetherField(open ? await collectionReadStateFor(db, row, userId, now) : undefined),
		});
	}
	const [consent] = await db
		.select({ userId: socialShareConsent.userId })
		.from(socialShareConsent)
		.where(eq(socialShareConsent.userId, userId));
	out.rightsConfirmed = Boolean(consent);
	out.removedBeforeAccept = await removedBeforeAcceptOf(userId, now);
	return out;
}

const REMOVED_BEFORE_ACCEPT_MAX = 100;

async function removedBeforeAcceptOf(recipientId: string, now: Date): Promise<string[]> {
	const since = new Date(now.getTime() - COLLECTION_SHARE_REMOVED_RECENT_DAYS * DAY_MS);
	const rows = await db
		.select({ id: socialCollectionShare.id })
		.from(socialCollectionShare)
		.where(
			and(
				eq(socialCollectionShare.recipientId, recipientId),
				eq(socialCollectionShare.status, "taken_down"),
				isNull(socialCollectionShare.copyCollectionId),
				gt(socialCollectionShare.resolvedAt, since),
			),
		)
		.orderBy(desc(socialCollectionShare.resolvedAt))
		.limit(REMOVED_BEFORE_ACCEPT_MAX);
	return rows.map((r) => r.id);
}

/** The list itself, for its recipient only and only while the share is open. */
export async function readCollectionShare(
	recipientId: string,
	shareId: string,
	now = new Date(),
): Promise<CollectionShareSnapshot> {
	const [share] = await db
		.select()
		.from(socialCollectionShare)
		.where(
			and(
				eq(socialCollectionShare.id, shareId),
				eq(socialCollectionShare.recipientId, recipientId),
			),
		);
	if (!share) throw new SocialError("not_found");
	if (
		(share.status !== "pending" && share.status !== "accepted") ||
		!share.matchKey ||
		!share.entries ||
		!(await canReceive(db, share, now))
	) {
		throw new SocialError("unavailable");
	}
	return {
		shareId: share.id,
		name: share.name,
		version: share.version,
		key: share.matchKey,
		entries: share.entries.map((e) => ({
			title: e.title,
			number: e.number,
			matchKey: e.matchKey,
			...storageOf(e),
		})),
		...(share.formerCopyIds.length > 0 ? { formerCopyIds: share.formerCopyIds } : {}),
	};
}

/**
 * Accept and apply record which version the recipient's device wrote into
 * which of their collections; decline is silent. Every changed circumstance
 * answers `unavailable`, never a reason.
 */
export async function respondToCollectionShare(
	recipientId: string,
	body: CollectionShareRespondBody,
	now = new Date(),
): Promise<void> {
	await db.transaction(async (tx) => {
		const [share] = await tx
			.select()
			.from(socialCollectionShare)
			.where(
				and(
					eq(socialCollectionShare.id, body.shareId),
					eq(socialCollectionShare.recipientId, recipientId),
				),
			)
			.for("update");
		if (!share) throw new SocialError("not_found");
		if (body.action === "decline") {
			if (share.status !== "pending") throw new SocialError("unavailable");
			await tx
				.update(socialCollectionShare)
				.set({
					status: "declined",
					matchKey: null,
					entries: null,
					appliedList: null,
					resolvedAt: now,
				})
				.where(eq(socialCollectionShare.id, share.id));
			await markSubjectRead(tx, "collection_share_received", share.id, now);
			return;
		}
		if (body.action === "leave") {
			if (share.status !== "accepted") throw new SocialError("unavailable");
			// Kept like a decline: the sender is not told, and sharing again does not ask anew.
			await tx
				.update(socialCollectionShare)
				.set({
					status: "declined",
					matchKey: null,
					entries: null,
					appliedList: null,
					copyCollectionId: null,
					formerCopyIds: copyIdsOf(share).slice(-FORMER_COPIES_MAX),
					resolvedAt: now,
				})
				.where(eq(socialCollectionShare.id, share.id));
			await deleteShareNotifications(tx, share.id);
			await closeCollectionRead(tx, share, recipientId, now);
			return;
		}
		// An accept whose answer was lost comes again with the same copy.
		const repeatedAccept =
			body.action === "accept" &&
			share.status === "accepted" &&
			share.copyCollectionId === body.copyCollectionId;
		if (repeatedAccept) return;
		const expected = body.action === "accept" ? "pending" : "accepted";
		if (share.status !== expected || !(await canReceive(tx, share, now))) {
			throw new SocialError("unavailable");
		}
		if (!body.version || body.version > share.version) throw new SocialError("invalid");
		if (body.action === "accept") {
			if (!body.copyCollectionId) throw new SocialError("invalid");
			await tx
				.update(socialCollectionShare)
				.set({
					status: "accepted",
					appliedVersion: body.version,
					appliedList: appliedListOf(share, body.version),
					copyCollectionId: body.copyCollectionId,
					resolvedAt: now,
				})
				.where(eq(socialCollectionShare.id, share.id));
			await markSubjectRead(tx, "collection_share_received", share.id, now);
			return;
		}
		await tx
			.update(socialCollectionShare)
			.set({
				appliedVersion: Math.max(body.version, share.appliedVersion ?? 0),
				...(body.version === share.version
					? { appliedList: appliedListOf(share, body.version) }
					: {}),
			})
			.where(eq(socialCollectionShare.id, share.id));
		if (body.version === share.version) {
			await markSubjectRead(tx, "collection_share_updated", share.id, now);
		}
	});
}

async function endShares(
	tx: Tx,
	where: SQL | undefined,
	now: Date,
	/** The side that ended it, when one did: they also leave the buddy reads the other started. */
	leaverId: string | null,
): Promise<SocialCollectionShare[]> {
	const ended = await tx
		.update(socialCollectionShare)
		.set({ status: "revoked", matchKey: null, entries: null, appliedList: null, resolvedAt: now })
		.where(and(inArray(socialCollectionShare.status, ["pending", "accepted"]), where))
		.returning();
	for (const share of ended) {
		await deleteShareNotifications(tx, share.id);
		await closeCollectionRead(tx, share, leaverId, now);
	}
	return ended;
}

/**
 * The sender stops sharing: an open offer is withdrawn, an accepted share gets
 * no more updates. The recipient's copy is theirs and stays.
 */
export async function revokeCollectionShare(
	senderId: string,
	shareId: string,
	now = new Date(),
): Promise<void> {
	await db.transaction(async (tx) => {
		const [share] = await tx
			.select({ status: socialCollectionShare.status })
			.from(socialCollectionShare)
			.where(
				and(eq(socialCollectionShare.id, shareId), eq(socialCollectionShare.senderId, senderId)),
			)
			.for("update");
		if (!share) throw new SocialError("not_found");
		if (share.status === "declined") {
			await tx
				.update(socialCollectionShare)
				.set({ status: "closed" })
				.where(eq(socialCollectionShare.id, shareId));
			return;
		}
		const ended = await endShares(tx, eq(socialCollectionShare.id, shareId), now, senderId);
		if (ended.length === 0) throw new SocialError("not_found");
	});
}

/** Used by the unfriend and block hooks. */
export async function endCollectionSharesBetween(tx: Tx, a: string, b: string, now: Date) {
	const between = or(
		and(eq(socialCollectionShare.senderId, a), eq(socialCollectionShare.recipientId, b)),
		and(eq(socialCollectionShare.senderId, b), eq(socialCollectionShare.recipientId, a)),
	);
	await endShares(tx, between, now, null);
	// A declined share shows to its sender as unanswered, so it has to leave their list with the rest.
	await tx
		.update(socialCollectionShare)
		.set({ status: "closed" })
		.where(and(eq(socialCollectionShare.status, "declined"), between));
}

async function tombstoneCopy(
	tx: Tx,
	userId: string,
	collectionId: string,
	now: Date,
): Promise<void> {
	await tx
		.update(syncCollections)
		.set({ deleted: true, coverImage: null, updatedAt: now })
		.where(and(eq(syncCollections.userId, userId), eq(syncCollections.collectionId, collectionId)));
	await tx
		.update(syncCollectionBooks)
		.set({ deleted: true, updatedAt: now })
		.where(
			and(
				eq(syncCollectionBooks.userId, userId),
				eq(syncCollectionBooks.collectionId, collectionId),
				eq(syncCollectionBooks.deleted, false),
			),
		);
	await tx
		.update(syncCollectionEntries)
		.set({ deleted: true, updatedAt: now })
		.where(
			and(
				eq(syncCollectionEntries.userId, userId),
				eq(syncCollectionEntries.collectionId, collectionId),
				eq(syncCollectionEntries.deleted, false),
			),
		);
}

/**
 * Takes the reported list down for everyone the sender shared it with: the
 * lists are erased, every copy is tombstoned for its owner's next sync and the
 * collection can never be shared again. Recipients get a neutral inbox item;
 * the sender gets the statement of reasons from the caller.
 */
export async function takeDownCollectionShare(
	tx: Tx,
	shareId: string,
	noticeId: string,
	now: Date,
	/** From the notice, for when the reported share row went with its recipient's account. */
	asReported?: { senderId: string; collectionId: string | null | undefined },
): Promise<{ removed: number }> {
	const [row] = await tx
		.select({
			senderId: socialCollectionShare.senderId,
			collectionId: socialCollectionShare.collectionId,
		})
		.from(socialCollectionShare)
		.where(eq(socialCollectionShare.id, shareId));
	const reported =
		row ??
		(asReported?.collectionId
			? { senderId: asReported.senderId, collectionId: asReported.collectionId }
			: null);
	if (!reported) return { removed: 0 };
	// Share rows go with either account; this record is what keeps the collection unshareable.
	await tx
		.insert(socialCollectionTakedown)
		.values({ ...reported, noticeId, createdAt: now })
		.onConflictDoNothing();
	const shares = await tx
		.select()
		.from(socialCollectionShare)
		.where(
			and(
				eq(socialCollectionShare.senderId, reported.senderId),
				eq(socialCollectionShare.collectionId, reported.collectionId),
				ne(socialCollectionShare.status, "taken_down"),
			),
		)
		.for("update");
	for (const share of shares) {
		await tx
			.update(socialCollectionShare)
			.set({
				status: "taken_down",
				matchKey: null,
				entries: null,
				appliedList: null,
				resolvedAt: now,
			})
			.where(eq(socialCollectionShare.id, share.id));
		await deleteShareNotifications(tx, share.id);
		await closeCollectionRead(tx, share, null, now);
		const copies = copyIdsOf(share);
		if (copies.length === 0) continue;
		for (const copyId of copies) await tombstoneCopy(tx, share.recipientId, copyId, now);
		await createNotification(
			tx,
			{
				recipientId: share.recipientId,
				actorId: null,
				type: "share_removed",
				subjectId: `${noticeId}:${share.id}`,
				payload: { text: COLLECTION_SHARE_REMOVED_TEXT },
			},
			now,
		);
	}
	return { removed: shares.length };
}
