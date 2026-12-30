import { eq } from "drizzle-orm";
import { db, type Tx } from "~/db";
import { user as authUser } from "~/db/auth-schema";
import {
	socialNotice,
	socialRestriction,
	syncBookmarks,
	syncBooks,
	syncCollectionBooks,
	syncCollectionEntries,
	syncCollections,
	syncConnectors,
	syncCustomThemes,
	syncGlossaryEntries,
	syncHighlights,
	syncPageMarks,
	syncReadingGoals,
	syncReadingSessions,
	syncSavedMixes,
	syncSeries,
	syncSettings,
	syncSmartShelves,
	syncSpeedTests,
	syncWishlist,
} from "~/db/schema";
import { purgeOrphanRevisions } from "./book-revisions";
import { releaseUnreferencedOriginalsOf } from "./originals/service";
import { purgeDiscussionOf } from "./social/buddy-read-discussion";
import { endBuddyReadsOf } from "./social/buddy-reads";
import { releaseHandlesForDeletedUser } from "./social/handle";
import { purgeProfileHighlightsOf } from "./social/profile-highlights";

export async function clearUserCloudData(userId: string): Promise<void> {
	await db.transaction((tx) => purgeCloudData(tx, userId));
	releaseUnreferencedOriginalsOf(userId);
}

// The sync tables key on a plain userId with no FK to the user table, so they
// are not cascade-deleted and must be purged explicitly. Deletes run
// sequentially because a transaction uses one connection, where concurrent
// queries rely on pg behaviour deprecated for removal in pg@9.

/** "Clear cloud data": the user keeps the account, its social profile and series. */
export async function purgeCloudData(tx: Tx, userId: string): Promise<void> {
	const removed = await tx
		.delete(syncBooks)
		.where(eq(syncBooks.userId, userId))
		.returning({ originUserId: syncBooks.originUserId });
	await purgeOrphanRevisions(tx, [userId, ...removed.map((r) => r.originUserId)]);
	// Without books the user no longer counts in any buddy read; a read nobody
	// else is left in goes now rather than lingering until someone opens it.
	await endBuddyReadsOf(tx, userId);
	await purgeProfileHighlightsOf(tx, userId);
	await tx.delete(syncHighlights).where(eq(syncHighlights.userId, userId));
	await tx.delete(syncGlossaryEntries).where(eq(syncGlossaryEntries.userId, userId));
	await tx.delete(syncReadingGoals).where(eq(syncReadingGoals.userId, userId));
	await tx.delete(syncCollections).where(eq(syncCollections.userId, userId));
	await tx.delete(syncCollectionBooks).where(eq(syncCollectionBooks.userId, userId));
	await tx.delete(syncCollectionEntries).where(eq(syncCollectionEntries.userId, userId));
	await tx.delete(syncSmartShelves).where(eq(syncSmartShelves.userId, userId));
	await tx.delete(syncBookmarks).where(eq(syncBookmarks.userId, userId));
	await tx.delete(syncPageMarks).where(eq(syncPageMarks.userId, userId));
	await tx.delete(syncWishlist).where(eq(syncWishlist.userId, userId));
	await tx.delete(syncConnectors).where(eq(syncConnectors.userId, userId));
	await tx.delete(syncSpeedTests).where(eq(syncSpeedTests.userId, userId));
	await tx.delete(syncCustomThemes).where(eq(syncCustomThemes.userId, userId));
	await tx.delete(syncSavedMixes).where(eq(syncSavedMixes.userId, userId));
	await tx.delete(syncSettings).where(eq(syncSettings.userId, userId));
}

// Must run while the user row still exists: the handle release matches on
// user_id, which the FK nulls once the row is gone. Social tables cascade.
export async function purgeUserSyncData(tx: Tx, userId: string): Promise<void> {
	await releaseHandlesForDeletedUser(tx, userId);
	await purgeDiscussionOf(tx, userId, new Date());
	await purgeCloudData(tx, userId);
	await purgeProfileHighlightsOf(tx, userId, { withMarkers: true });
	await tx.delete(syncSeries).where(eq(syncSeries.userId, userId));
	await tx.delete(syncReadingSessions).where(eq(syncReadingSessions.userId, userId));
	// Notices and takedown records stay for their retention period; only the
	// notifier's identity goes. Restrictions end with the account.
	await tx
		.update(socialNotice)
		.set({ notifierUserId: null, notifierName: null, notifierEmail: null })
		.where(eq(socialNotice.notifierUserId, userId));
	await tx.delete(socialRestriction).where(eq(socialRestriction.userId, userId));
}

// The only way an account is deleted: the purge and the user row go in one
// transaction, and the user delete cascades to the session and account tables.
// Callers re-authenticate the user first (accountDeletionRefusal).
export async function deleteUserAccount(userId: string): Promise<void> {
	await db.transaction(async (tx) => {
		await purgeUserSyncData(tx, userId);
		await tx.delete(authUser).where(eq(authUser.id, userId));
	});
	releaseUnreferencedOriginalsOf(userId);
}
