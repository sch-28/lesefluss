import {
	BOOK_READERS_MAX,
	type BookReader,
	type CollectionShareEntry,
	collectionShareMatcher,
} from "@lesefluss/core";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import {
	buddyRead,
	buddyReadMember,
	socialCollectionShare,
	syncBookCopy,
	syncBooks,
	syncConnectors,
} from "~/db/schema";
import { blockedEitherWayAmong, isBanned, loadSocialUsers } from "./relationship";

/** Recipients of the owner's lists that name this file with a place in her storage. */
async function listRecipientsOf(
	exec: DbExecutor,
	ownerId: string,
	sha256: string,
): Promise<string[]> {
	const shares = await exec
		.select({
			recipientId: socialCollectionShare.recipientId,
			matchKey: socialCollectionShare.matchKey,
			entries: socialCollectionShare.entries,
			appliedList: socialCollectionShare.appliedList,
		})
		.from(socialCollectionShare)
		.where(
			and(
				eq(socialCollectionShare.senderId, ownerId),
				// Not pending: the sender sees a declined share as pending, so counting
				// pending ones would let her tell a decline from the readers answer.
				eq(socialCollectionShare.status, "accepted"),
				isNotNull(socialCollectionShare.matchKey),
			),
		);
	const recipients: string[] = [];
	for (const share of shares) {
		if (!share.matchKey) continue;
		const digest = await (await collectionShareMatcher(share.matchKey))(sha256);
		const names = (entries: CollectionShareEntry[] | null | undefined) =>
			(entries ?? []).some((e) => e.storage && e.matchKey === digest);
		if (names(share.entries) || names(share.appliedList?.entries)) {
			recipients.push(share.recipientId);
		}
	}
	return recipients;
}

/**
 * The friends who read `ownerId`'s page book `bookId` from her file, each with
 * the owner's connections shared with them; null when that is not her own live
 * book. A text book's copies read its synced text, so it has no readers here.
 */
export async function bookReaders(
	exec: DbExecutor,
	ownerId: string,
	bookId: string,
	now = new Date(),
): Promise<BookReader[] | null> {
	const [book] = await exec
		.select({ positionUnit: syncBooks.positionUnit, sourceSha256: syncBooks.sourceSha256 })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, ownerId),
				eq(syncBooks.bookId, bookId),
				eq(syncBooks.originUserId, ownerId),
				eq(syncBooks.deleted, false),
			),
		);
	if (!book) return null;
	if (book.positionUnit !== "page" || !book.sourceSha256) return [];

	// A copy of a book merged into this one reads this book's file and place.
	const merged = await exec
		.select({ bookId: syncBooks.bookId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, ownerId),
				eq(syncBooks.originUserId, ownerId),
				eq(syncBooks.deleted, true),
				eq(syncBooks.mergedInto, bookId),
				eq(syncBooks.sourceSha256, book.sourceSha256),
			),
		);
	const originBookIds = [bookId, ...merged.map((m) => m.bookId)];
	const copies = await exec
		.select({ userId: syncBooks.userId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.originUserId, ownerId),
				inArray(syncBooks.originBookId, originBookIds),
				ne(syncBooks.userId, ownerId),
				eq(syncBooks.deleted, false),
				eq(syncBooks.positionUnit, "page"),
			),
		);
	const candidates = [
		...new Set([
			...copies.map((c) => c.userId),
			...(await listRecipientsOf(exec, ownerId, book.sourceSha256)),
		]),
	];
	const blocked = await blockedEitherWayAmong(exec, ownerId, candidates);
	const users = await loadSocialUsers(
		exec,
		candidates.filter((id) => !blocked.has(id)),
	);
	const readerIds = [...users.values()]
		.filter((u) => !isBanned(u, now))
		.map((u) => u.id)
		.slice(0, BOOK_READERS_MAX);
	if (readerIds.length === 0) return [];

	const shared = await exec
		.select({ userId: syncConnectors.userId, connectorId: syncConnectors.sharedByConnectorId })
		.from(syncConnectors)
		.where(
			and(
				inArray(syncConnectors.userId, readerIds),
				eq(syncConnectors.sharedBy, ownerId),
				eq(syncConnectors.deleted, false),
				isNotNull(syncConnectors.sharedByConnectorId),
			),
		);
	const reaches = new Map<string, string[]>();
	for (const row of shared) {
		if (!row.connectorId) continue;
		reaches.set(row.userId, [...(reaches.get(row.userId) ?? []), row.connectorId]);
	}
	const cloudReaders = await readersOfCloudFile(exec, ownerId, originBookIds, readerIds);
	return readerIds.map((id) => ({
		userId: id,
		// biome-ignore lint/style/noNonNullAssertion: readerIds come from `users`.
		name: users.get(id)!.name.slice(0, 200),
		reaches: (reaches.get(id) ?? []).sort(),
		readsCloud: cloudReaders.has(id),
	}));
}

/**
 * Readers whose live copy came from a buddy read they are still in: the copies
 * `originalReadableByCopy` lets read the owner's file in Lesefluss cloud.
 */
async function readersOfCloudFile(
	exec: DbExecutor,
	ownerId: string,
	originBookIds: string[],
	readerIds: string[],
): Promise<Set<string>> {
	const rows = await exec
		.selectDistinct({ userId: syncBookCopy.userId })
		.from(syncBookCopy)
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, syncBookCopy.userId),
				eq(syncBooks.bookId, syncBookCopy.bookId),
				eq(syncBooks.deleted, false),
				eq(syncBooks.positionUnit, "page"),
			),
		)
		.innerJoin(
			buddyReadMember,
			and(
				eq(buddyReadMember.userId, syncBookCopy.userId),
				eq(buddyReadMember.bookId, syncBookCopy.bookId),
				eq(buddyReadMember.state, "active"),
			),
		)
		.innerJoin(
			buddyRead,
			and(
				eq(buddyRead.id, buddyReadMember.buddyReadId),
				eq(buddyRead.originUserId, ownerId),
				eq(buddyRead.originBookId, syncBookCopy.originBookId),
			),
		)
		.where(
			and(
				eq(syncBookCopy.originUserId, ownerId),
				inArray(syncBookCopy.originBookId, originBookIds),
				eq(syncBookCopy.via, "buddy_read"),
				inArray(syncBookCopy.userId, readerIds),
			),
		);
	return new Set(rows.map((r) => r.userId));
}
