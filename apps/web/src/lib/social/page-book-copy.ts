import { and, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import {
	buddyRead,
	buddyReadMember,
	socialTakedown,
	syncBookCopy,
	syncBooks,
	syncOriginalFiles,
} from "~/db/schema";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import type { BookOrigin } from "~/lib/origin";
import { hasBlockEitherWay, isBanned, loadSocialUsers } from "./relationship";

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

/** Whether the owner still keeps a live page book of this file behind `origin`: the origin itself, or the book a "Keep one" merged it into. */
async function ownerKeepsFile(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
): Promise<boolean> {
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
	if (!row) return false;
	const bookId = row.deleted ? row.mergedInto : origin.originBookId;
	if (!bookId) return false;
	const [kept] = await exec
		.select({ bookId: syncBooks.bookId })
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
	return Boolean(kept);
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
 * The origin owner's ready file of this fingerprint while a friend may read it:
 * the owner still keeps a live book of that file, neither the origin nor any
 * other of the owner's books of that file is taken down, and the owner is
 * neither banned nor restricted from sharing.
 */
export async function sharedOriginalOf(
	exec: DbExecutor,
	origin: BookOrigin,
	sha256: string,
	now: Date,
): Promise<SyncOriginalFile | null> {
	if (!(await ownerKeepsFile(exec, origin, sha256))) return null;
	if (await isFileTakenDown(exec, origin.originUserId, sha256)) return null;
	if (await isSharingSuspended(origin.originUserId, now, exec)) return null;
	const owner = (await loadSocialUsers(exec, [origin.originUserId])).get(origin.originUserId);
	if (!owner || isBanned(owner, now)) return null;
	const [file] = await exec
		.select()
		.from(syncOriginalFiles)
		.where(
			and(
				eq(syncOriginalFiles.userId, origin.originUserId),
				eq(syncOriginalFiles.sha256, sha256),
				eq(syncOriginalFiles.state, "ready"),
			),
		);
	return file ?? null;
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
