import { and, eq, exists, inArray, isNotNull, isNull, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "~/db";
import {
	buddyRead,
	buddyReadMember,
	socialTakedown,
	syncBookCopy,
	syncBooks,
	syncConnectors,
	syncOriginalFiles,
} from "~/db/schema";
import { isSharingSuspended, sharingSuspendedAmong } from "~/lib/moderation/restrictions";
import type { BookOrigin } from "~/lib/origin";
import {
	blockedEitherWayAmong,
	hasBlockEitherWay,
	isBanned,
	loadSocialUsers,
} from "./relationship";

type SyncOriginalFile = typeof syncOriginalFiles.$inferSelect;

/** A page book's pages are a file, never rows in Postgres (ADR-0004 amendment). */
export function isPageBookRow(): SQL {
	return and(
		eq(syncBooks.deleted, false),
		eq(syncBooks.positionUnit, "page"),
		isNotNull(syncBooks.sourceSha256),
		isNull(syncBooks.seriesId),
	) as SQL;
}

export type PageBookSource = BookOrigin & {
	title: string;
	author: string | null;
	wordCount: number | null;
	contentRev: number;
	textRev: number;
	tokenizerVersion: number;
	positionUnit: string;
	sourceSha256: string;
};

/** The page book `(userId, bookId)` a buddy read can be started on, or null. */
export async function pageBookSource(
	exec: DbExecutor,
	userId: string,
	bookId: string,
): Promise<PageBookSource | null> {
	const [row] = await exec
		.select({
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
			title: syncBooks.title,
			author: syncBooks.author,
			wordCount: syncBooks.wordCount,
			contentRev: syncBooks.contentRev,
			textRev: syncBooks.textRev,
			tokenizerVersion: syncBooks.tokenizerVersion,
			positionUnit: syncBooks.positionUnit,
			sourceSha256: syncBooks.sourceSha256,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId), isPageBookRow()));
	return row?.sourceSha256 ? { ...row, sourceSha256: row.sourceSha256 } : null;
}

export type StoragePlace = { sourceConnectorId: string; sourcePath: string };
type KeptBook = { sourceConnectorId: string | null; sourcePath: string | null };

/** The owner's live page book of this file behind `origin`: the origin itself, or the book a "Keep one" merged it into. */
async function ownerKeptBook(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
): Promise<KeptBook | null> {
	const [row] = await exec
		.select({ deleted: syncBooks.deleted, mergedInto: syncBooks.mergedInto })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, origin.originUserId),
				eq(syncBooks.bookId, origin.originBookId),
				eq(syncBooks.originUserId, origin.originUserId),
				eq(syncBooks.positionUnit, "page"),
				eq(syncBooks.sourceSha256, sha256),
			),
		);
	if (!row) return null;
	const bookId = row.deleted ? row.mergedInto : origin.originBookId;
	if (!bookId) return null;
	const [kept] = await exec
		.select({ sourceConnectorId: syncBooks.sourceConnectorId, sourcePath: syncBooks.sourcePath })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, origin.originUserId),
				eq(syncBooks.bookId, bookId),
				eq(syncBooks.originUserId, origin.originUserId),
				eq(syncBooks.sourceSha256, sha256),
				isPageBookRow(),
			),
		);
	return kept ?? null;
}

/** The file is one per owner and fingerprint, so a takedown of any of the owner's books of it takes it down. */
async function isFileTakenDown(
	exec: DbExecutor,
	ownerId: string,
	sha256: string,
): Promise<boolean> {
	const books = exec
		.select({ bookId: syncBooks.bookId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, ownerId),
				eq(syncBooks.originUserId, ownerId),
				eq(syncBooks.sourceSha256, sha256),
			),
		);
	const [row] = await exec
		.select({ id: socialTakedown.id })
		.from(socialTakedown)
		.where(
			and(
				eq(socialTakedown.scope, "origin"),
				eq(socialTakedown.originUserId, ownerId),
				inArray(socialTakedown.originBookId, books),
			),
		)
		.limit(1);
	return Boolean(row);
}

/**
 * The owner's kept book of this file while a friend may read it: the owner
 * still keeps a live book of that file, neither the origin nor any other of
 * the owner's books of that file is taken down, and the owner is neither
 * banned nor restricted from sharing.
 */
async function ownerSharesFile(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
	now: Date,
): Promise<KeptBook | null> {
	const kept = await ownerKeptBook(exec, origin, sha256);
	if (!kept) return null;
	if (await isFileTakenDown(exec, origin.originUserId, sha256)) return null;
	if (!(await ownerMayShare(exec, origin.originUserId, now))) return null;
	return kept;
}

async function ownerMayShare(exec: DbExecutor, ownerId: string, now: Date): Promise<boolean> {
	if (await isSharingSuspended(ownerId, now, exec)) return false;
	const owner = (await loadSocialUsers(exec, [ownerId])).get(ownerId);
	return Boolean(owner && !isBanned(owner, now));
}

/** `ownerMayShare` and no block either way with `viewerId`, for all owners in a fixed number of queries. */
async function ownersSharingWith(
	exec: DbExecutor,
	viewerId: string,
	ownerIds: string[],
	now: Date,
): Promise<Set<string>> {
	if (ownerIds.length === 0) return new Set();
	const suspended = await sharingSuspendedAmong(exec, ownerIds, now);
	const owners = await loadSocialUsers(exec, ownerIds);
	const blocked = await blockedEitherWayAmong(exec, viewerId, ownerIds);
	return new Set(
		ownerIds.filter((id) => {
			const owner = owners.get(id);
			return owner && !isBanned(owner, now) && !suspended.has(id) && !blocked.has(id);
		}),
	);
}

async function readyFileOf(
	exec: DbExecutor,
	ownerId: string,
	sha256: string,
): Promise<SyncOriginalFile | null> {
	const [file] = await exec
		.select()
		.from(syncOriginalFiles)
		.where(
			and(
				eq(syncOriginalFiles.userId, ownerId),
				eq(syncOriginalFiles.sha256, sha256),
				eq(syncOriginalFiles.state, "ready"),
			),
		);
	return file ?? null;
}

/** The origin owner's ready file of this fingerprint while a friend may read it (`ownerSharesFile`). */
export async function sharedOriginalOf(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
	now: Date,
): Promise<SyncOriginalFile | null> {
	if (!(await ownerSharesFile(exec, origin, sha256, now))) return null;
	return readyFileOf(exec, origin.originUserId, sha256);
}

/**
 * Whether a page copy of this origin can be read, and from where: the
 * owner's storage place (a storage copy), else the owner's synced file.
 * Null when neither is shared.
 */
export async function pageCopySourceOf(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
	now: Date,
): Promise<{ storagePlace: StoragePlace | null } | null> {
	const kept = await ownerSharesFile(exec, origin, sha256, now);
	if (!kept) return null;
	if (kept.sourceConnectorId && kept.sourcePath) {
		return {
			storagePlace: { sourceConnectorId: kept.sourceConnectorId, sourcePath: kept.sourcePath },
		};
	}
	return (await readyFileOf(exec, origin.originUserId, sha256)) ? { storagePlace: null } : null;
}

/**
 * The file a buddy-read copy may download: `userId`'s live page book
 * `bookId` must be a copy a buddy read made, its holder an active member of a
 * read on that origin with this very book, with no block either way with the
 * owner, and the owner's file still shared (`sharedOriginalOf`). Anything
 * else is null, which the caller answers like a missing file.
 */
export async function originalReadableByCopy(
	exec: DbExecutor,
	userId: string,
	bookId: string,
	now: Date,
): Promise<SyncOriginalFile | null> {
	const [copy] = await exec
		.select({
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
			sourceSha256: syncBooks.sourceSha256,
		})
		.from(syncBooks)
		.innerJoin(
			syncBookCopy,
			and(
				eq(syncBookCopy.userId, syncBooks.userId),
				eq(syncBookCopy.bookId, syncBooks.bookId),
				eq(syncBookCopy.originUserId, syncBooks.originUserId),
				eq(syncBookCopy.originBookId, syncBooks.originBookId),
				eq(syncBookCopy.via, "buddy_read"),
			),
		)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId), isPageBookRow()));
	if (!copy?.sourceSha256 || copy.originUserId === userId) return null;
	const [membership] = await exec
		.select({ id: buddyReadMember.buddyReadId })
		.from(buddyReadMember)
		.innerJoin(buddyRead, eq(buddyRead.id, buddyReadMember.buddyReadId))
		.where(
			and(
				eq(buddyReadMember.userId, userId),
				eq(buddyReadMember.bookId, bookId),
				eq(buddyReadMember.state, "active"),
				eq(buddyRead.originUserId, copy.originUserId),
				eq(buddyRead.originBookId, copy.originBookId),
			),
		)
		.limit(1);
	if (!membership) return null;
	if (await hasBlockEitherWay(exec, userId, copy.originUserId)) return null;
	return sharedOriginalOf(exec, copy, copy.sourceSha256, now);
}

export type StorageCopyPlace =
	| (StoragePlace & { sourceConnectorLabel: string | null; sourceOwnerId: string })
	| { sourcePlaceWithheld: true };

/**
 * The storage place of each of `viewerId`'s live page copies, resolved from
 * the origin owner's kept book of the same file (as `ownerSharesFile`), never
 * from the copy's own row. The place, its owner and the owner's name for the
 * connection go only to an active member of a read on that origin with this
 * copy; a former member learns only that a place exists, never the
 * connection's address. A block either way hides the place.
 */
export async function storageCopyPlaces(
	exec: DbExecutor,
	viewerId: string,
	now: Date,
): Promise<Map<string, StorageCopyPlace>> {
	const copy = alias(syncBooks, "copy");
	const origin = alias(syncBooks, "origin_book");
	const kept = alias(syncBooks, "kept");
	const ownerBook = alias(syncBooks, "owner_book");
	const isMember = exists(
		exec
			.select({ one: sql`1` })
			.from(buddyReadMember)
			.innerJoin(buddyRead, eq(buddyRead.id, buddyReadMember.buddyReadId))
			.where(
				and(
					eq(buddyReadMember.userId, copy.userId),
					eq(buddyReadMember.bookId, copy.bookId),
					eq(buddyReadMember.state, "active"),
					eq(buddyRead.originUserId, copy.originUserId),
					eq(buddyRead.originBookId, copy.originBookId),
				),
			),
	);
	const takenDown = exists(
		exec
			.select({ one: sql`1` })
			.from(socialTakedown)
			.where(
				and(
					eq(socialTakedown.scope, "origin"),
					eq(socialTakedown.originUserId, kept.userId),
					inArray(
						socialTakedown.originBookId,
						exec
							.select({ bookId: ownerBook.bookId })
							.from(ownerBook)
							.where(
								and(
									eq(ownerBook.userId, kept.userId),
									eq(ownerBook.originUserId, kept.userId),
									eq(ownerBook.sourceSha256, copy.sourceSha256),
								),
							),
					),
				),
			),
	);
	const rows = await exec
		.select({
			bookId: copy.bookId,
			ownerId: kept.userId,
			sourceConnectorId: kept.sourceConnectorId,
			sourcePath: kept.sourcePath,
			label: syncConnectors.label,
			isMember: sql<boolean>`${isMember}`,
		})
		.from(copy)
		.innerJoin(
			origin,
			and(
				eq(origin.userId, copy.originUserId),
				eq(origin.bookId, copy.originBookId),
				eq(origin.originUserId, copy.originUserId),
				eq(origin.positionUnit, "page"),
				eq(origin.sourceSha256, copy.sourceSha256),
			),
		)
		.innerJoin(
			kept,
			and(
				eq(kept.userId, origin.userId),
				eq(
					kept.bookId,
					sql`CASE WHEN ${origin.deleted} THEN ${origin.mergedInto} ELSE ${origin.bookId} END`,
				),
				eq(kept.originUserId, origin.userId),
				eq(kept.sourceSha256, copy.sourceSha256),
				eq(kept.deleted, false),
				eq(kept.positionUnit, "page"),
				isNull(kept.seriesId),
				isNotNull(kept.sourceConnectorId),
				isNotNull(kept.sourcePath),
			),
		)
		.leftJoin(
			syncConnectors,
			and(
				eq(syncConnectors.userId, kept.userId),
				eq(syncConnectors.connectorId, kept.sourceConnectorId),
				eq(syncConnectors.deleted, false),
			),
		)
		.where(
			and(
				eq(copy.userId, viewerId),
				ne(copy.originUserId, viewerId),
				eq(copy.deleted, false),
				eq(copy.positionUnit, "page"),
				isNotNull(copy.sourceSha256),
				isNull(copy.seriesId),
				sql`NOT ${takenDown}`,
			),
		);
	const places = new Map<string, StorageCopyPlace>();
	const sharing = await ownersSharingWith(
		exec,
		viewerId,
		[...new Set(rows.map((r) => r.ownerId))],
		now,
	);
	for (const row of rows) {
		if (!row.sourceConnectorId || !row.sourcePath) continue;
		if (!sharing.has(row.ownerId)) continue;
		places.set(
			row.bookId,
			row.isMember
				? {
						sourceConnectorId: row.sourceConnectorId,
						sourcePath: row.sourcePath,
						sourceConnectorLabel: row.label ?? null,
						sourceOwnerId: row.ownerId,
					}
				: { sourcePlaceWithheld: true },
		);
	}
	return places;
}
