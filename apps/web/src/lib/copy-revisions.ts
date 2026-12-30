import { FIRST_CONTENT_REV, translatorBetweenRevisions } from "@lesefluss/core";
import { and, eq, gt, gte, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import type { Tx } from "~/db";
import { syncBooks } from "~/db/schema";
import { copyBlobBytes } from "~/lib/blobs/access";
import { revisionMapsBetween } from "./book-revisions";
import {
	contentQuotaBytes,
	contentUsage,
	lockContentQuota,
	markupBytesOf,
	usageMakingRoom,
} from "./content-quota";
import { isSharingSuspended } from "./moderation/restrictions";
import { isOriginTakenDown } from "./moderation/takedown";
import { remapStoredAnchors } from "./revision-remap";
import { hasBlockEitherWay } from "./social/relationship";

const owner = alias(syncBooks, "owner");

/**
 * Brings each of `userId`'s copies of someone else's book up to the revision
 * the owner's row holds, with every stored anchor of the copy carried onto it,
 * so the account's devices take the new text in on their pull. A copy stored
 * without text (pushed back after Clear cloud data, whose text the push may
 * not set) gets the owner's text the same way. A copy stays as it is where no
 * map leads on, the owner's book was taken down, the owner's sharing is
 * suspended, either side blocked the other, or the new text does not fit the
 * account's quota. A row raised past a text change is withheld from a client
 * that cannot read revisions, which keeps the copy it has, so without
 * `revisionsCapable` only a copy without text is filled, and only while the
 * owner's book is still at its first revision. A copy's first revision may
 * hold another text than its owner's, so the owner's text revision carries
 * over only onto the same text, and never lowers the copy's own.
 * Moves no `updated_at`.
 */
export async function catchUpCopies(
	tx: Tx,
	userId: string,
	revisionsCapable = true,
): Promise<void> {
	if ((await copiesBehind(tx, userId, revisionsCapable)).length === 0) return;
	await lockContentQuota(tx, userId);
	// Read again under the lock: a push may have replaced a copy's text meanwhile.
	const behind = await copiesBehind(tx, userId, revisionsCapable);
	const quota = contentQuotaBytes();
	let room = quota - (await contentUsage(tx, userId));
	for (const copy of behind) {
		const addedBytes =
			Number(copy.addedBytes) +
			(await copyBlobBytes(tx, copy.originUserId, copy.originBookId, userId));
		if (addedBytes > room) room = quota - (await usageMakingRoom(tx, userId, addedBytes, quota));
		if (addedBytes > room) continue;
		try {
			if (await tx.transaction((sp) => catchUpCopy(sp, userId, copy))) room -= addedBytes;
		} catch (err) {
			console.error(`sync: catching up copy ${copy.bookId} failed`, err);
		}
	}
}

type CopyBehind = Awaited<ReturnType<typeof copiesBehind>>[number];

function copiesBehind(tx: Tx, userId: string, revisionsCapable: boolean) {
	const behind = and(isNotNull(syncBooks.content), gt(owner.contentRev, syncBooks.contentRev));
	const textless = and(isNull(syncBooks.content), gte(owner.contentRev, syncBooks.contentRev));
	const textlessAtFirst = and(
		isNull(syncBooks.content),
		eq(syncBooks.contentRev, FIRST_CONTENT_REV),
		eq(owner.contentRev, FIRST_CONTENT_REV),
	);
	return tx
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
			fromRev: syncBooks.contentRev,
			toRev: owner.contentRev,
			addedBytes: sql<string>`${textBytes(owner)} - ${textBytes(syncBooks)}`,
		})
		.from(syncBooks)
		.innerJoin(
			owner,
			and(eq(owner.userId, syncBooks.originUserId), eq(owner.bookId, syncBooks.originBookId)),
		)
		.where(
			and(
				eq(syncBooks.userId, userId),
				ne(syncBooks.originUserId, userId),
				eq(syncBooks.deleted, false),
				isNull(syncBooks.seriesId),
				eq(owner.deleted, false),
				isNotNull(owner.content),
				isNull(owner.seriesId),
				revisionsCapable ? or(behind, textless) : textlessAtFirst,
			),
		);
}

async function catchUpCopy(tx: Tx, userId: string, copy: CopyBehind): Promise<boolean> {
	if (await isOriginTakenDown(copy.originUserId, copy.originBookId, tx)) return false;
	if (await isSharingSuspended(copy.originUserId, new Date(), tx)) return false;
	if (await hasBlockEitherWay(tx, userId, copy.originUserId)) return false;
	const maps = await revisionMapsBetween(tx, copy, copy.fromRev, copy.toRev);
	const shift =
		maps &&
		translatorBetweenRevisions(
			new Map(maps.map((runs, i) => [copy.fromRev + i + 1, runs])),
			copy.fromRev,
			copy.toRev,
		);
	if (!shift) return false;
	const updated = await tx.execute(sql`
		UPDATE ${syncBooks} AS copy SET
			content = owner.content, chapters = owner.chapters, link_ranges = owner.link_ranges,
			markup = owner.markup,
			word_count = owner.word_count, file_size = owner.file_size,
			tokenizer_version = owner.tokenizer_version, content_rev = owner.content_rev,
			text_rev = CASE
				WHEN copy.content = owner.content AND copy.tokenizer_version = owner.tokenizer_version
				THEN GREATEST(copy.text_rev, owner.text_rev) ELSE owner.content_rev END
		FROM ${syncBooks} AS owner
		WHERE copy.user_id = ${userId} AND copy.book_id = ${copy.bookId}
		  AND copy.content_rev = ${copy.fromRev} AND NOT copy.deleted
		  AND owner.user_id = ${copy.originUserId} AND owner.book_id = ${copy.originBookId}
		  AND owner.content_rev = ${copy.toRev} AND NOT owner.deleted AND owner.content IS NOT NULL
	`);
	if ((updated.rowCount ?? 0) === 0) return false;
	await remapStoredAnchors(tx, userId, copy.bookId, shift, { linkRangesMoved: true });
	return true;
}

/** The quota bytes of what a catch-up replaces; the copy keeps its own cover. */
function textBytes(t: {
	content: AnyPgColumn;
	chapters: AnyPgColumn;
	linkRanges: AnyPgColumn;
	markup: AnyPgColumn;
}): SQL {
	const bytes = (c: unknown) => sql`COALESCE(octet_length(${c}), 0)`;
	return sql`(${bytes(t.content)} + ${bytes(t.chapters)} + ${bytes(t.linkRanges)} + ${markupBytesOf(t.markup)})`;
}
