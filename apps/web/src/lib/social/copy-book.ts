import { generateBookId } from "@lesefluss/book-import";
import { canReceiveBook } from "@lesefluss/core";
import { and, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import type { Tx } from "~/db";
import { type COPY_SOURCES, syncBookCopy, syncBooks } from "~/db/schema";
import { copyBlobBytes } from "~/lib/blobs/access";
import {
	ContentQuotaExceededError,
	lockContentQuota,
	reserveContentQuota,
	rowBlobBytes,
} from "~/lib/content-quota";
import { isUniqueViolation } from "~/lib/db-errors";
import type { BookOrigin } from "~/lib/origin";
import { SocialError } from "./errors";
import { pageBookSource, pageCopySourceOf } from "./page-book-copy";

export type CopyInput = {
	sourceUserId: string;
	sourceBookId: string;
	recipientId: string;
	via: (typeof COPY_SOURCES)[number];
	now?: Date;
	/** What the accepting client reads (`parseSyncCapabilities`); left out, it is not checked. */
	capabilities?: ReadonlySet<string>;
};

export type CopyResult = { bookId: string; created: boolean };

/**
 * What makes a row copyable: live, standalone, with content. A page book's
 * pages are a file on its own devices, never in Postgres, so it has nothing to copy.
 */
export function isShareableRow(): SQL {
	return and(
		eq(syncBooks.deleted, false),
		isNotNull(syncBooks.content),
		isNull(syncBooks.seriesId),
		eq(syncBooks.positionUnit, "word"),
	) as SQL;
}

/** The copyable row `(userId, bookId)`, or null. */
export async function shareableSource(
	exec: Tx,
	userId: string,
	bookId: string,
): Promise<
	| (BookOrigin & {
			title: string;
			author: string | null;
			wordCount: number | null;
			contentRev: number;
			textRev: number;
			tokenizerVersion: number;
	  })
	| null
> {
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
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId), isShareableRow()));
	return row ?? null;
}

export async function liveCopyOf(
	tx: Tx,
	userId: string,
	origin: BookOrigin,
): Promise<string | null> {
	const [row] = await tx
		.select({ bookId: syncBooks.bookId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.originUserId, origin.originUserId),
				eq(syncBooks.originBookId, origin.originBookId),
				eq(syncBooks.deleted, false),
			),
		);
	return row?.bookId ?? null;
}

async function sourceBlobBytes(tx: Tx, userId: string, bookId: string): Promise<number> {
	const [row] = await tx
		.select({
			bytes: rowBlobBytes,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	return Number(row?.bytes ?? 0);
}

/** A copy counts against the recipient's quota; one that does not fit is refused, not trimmed. */
async function reserveCopyQuota(tx: Tx, input: CopyInput): Promise<void> {
	const bytes =
		(await sourceBlobBytes(tx, input.sourceUserId, input.sourceBookId)) +
		(await copyBlobBytes(tx, input.sourceUserId, input.sourceBookId, input.recipientId));
	try {
		await reserveContentQuota(tx, input.recipientId, bytes);
	} catch (err) {
		if (err instanceof ContentQuotaExceededError) throw new SocialError("quota_exceeded");
		throw err;
	}
}

/**
 * What a copy is made from: a text book, or for a buddy read a page book
 * whose origin owner shares its file or its storage place (a storage copy).
 */
async function copySourceRow(tx: Tx, input: CopyInput, now: Date) {
	const text = await shareableSource(tx, input.sourceUserId, input.sourceBookId);
	if (text) return { ...text, positionUnit: "word", hasStoragePlace: false };
	if (input.via !== "buddy_read") return null;
	const page = await pageBookSource(tx, input.sourceUserId, input.sourceBookId);
	if (!page) return null;
	const readable = await pageCopySourceOf(tx, page, page.sourceSha256, now);
	if (!readable) return null;
	return { ...page, hasStoragePlace: readable.storagePlace !== null };
}

/**
 * Gives `recipientId` the source book as their own row, or links them to the
 * copy they already hold of the same origin. Text content never leaves
 * Postgres: the row is written with INSERT ... SELECT. A page copy holds no
 * content and reads its owner's synced file (`originalReadableByCopy`). The copy record is what lets a
 * push after Clear cloud data keep the origin. Shared by shares and buddy reads.
 */
export async function copyBookForUser(tx: Tx, input: CopyInput): Promise<CopyResult> {
	const now = input.now ?? new Date();
	const source = await copySourceRow(tx, input, now);
	if (!source) throw new SocialError("unavailable");
	// A sync pull would withhold the copy from this client: a row it never sees, on its quota.
	const recipientView = {
		viewerId: input.recipientId,
		originUserId: source.originUserId,
		hasStoragePlace: source.hasStoragePlace,
	};
	if (input.capabilities && !canReceiveBook(source, input.capabilities, recipientView)) {
		throw new SocialError("update_required");
	}
	// Before the live-copy check: the sync push holds the same lock across its own
	// duplicate-origin check and upsert, so either side sees the other's row.
	await lockContentQuota(tx, input.recipientId);
	const existing = await liveCopyOf(tx, input.recipientId, source);
	if (existing) return { bookId: existing, created: false };
	await reserveCopyQuota(tx, input);

	const stamp = now.toISOString();
	for (let attempt = 0; attempt < 2; attempt++) {
		const bookId = generateBookId();
		let rowCount = 0;
		try {
			// A savepoint: a unique violation must not abort the caller's transaction.
			rowCount = await tx.transaction(async (sp) => {
				const insert = source.positionUnit === "page" ? insertPageCopy : insertTextCopy;
				const result = await sp.execute(insert(input, bookId, stamp));
				return result.rowCount ?? 0;
			});
		} catch (err) {
			// The live-origin index fired: a racing copy landed first, so link to it.
			if (isUniqueViolation(err)) {
				const raced = await liveCopyOf(tx, input.recipientId, source);
				if (raced) return { bookId: raced, created: false };
			}
			throw err;
		}
		if (rowCount === 0) {
			// Either the 8-hex id collided (retry) or the source vanished meanwhile.
			if (!(await copySourceRow(tx, input, now))) {
				throw new SocialError("unavailable");
			}
			continue;
		}
		await tx.insert(syncBookCopy).values({
			userId: input.recipientId,
			bookId,
			originUserId: source.originUserId,
			originBookId: source.originBookId,
			via: input.via,
			createdAt: now,
		});
		return { bookId, created: true };
	}
	throw new Error("could not allocate a book id");
}

function insertTextCopy(input: CopyInput, bookId: string, stamp: string): SQL {
	return sql`
		INSERT INTO ${syncBooks} (
			user_id, book_id, origin_user_id, origin_book_id, title, author, file_size, word_count,
			word_position, content, tokenizer_version, content_rev, text_rev, cover_image, chapters, link_ranges, markup, source, catalog_id,
			description, language, deleted, chapter_status, added_at, updated_at, metadata_updated_at
		)
		SELECT ${input.recipientId}, ${bookId}, origin_user_id, origin_book_id, title, author, file_size, word_count,
			0, content, tokenizer_version, content_rev, text_rev, cover_image, chapters, link_ranges, markup, source, catalog_id,
			description, language, false, 'fetched', ${stamp}::timestamp, ${stamp}::timestamp, ${stamp}::timestamp
		FROM ${syncBooks}
		WHERE user_id = ${input.sourceUserId} AND book_id = ${input.sourceBookId}
		  AND NOT deleted AND content IS NOT NULL AND series_id IS NULL AND position_unit = 'word'
		ON CONFLICT (user_id, book_id) DO NOTHING
	`;
}

/** A page book's copy: its page count, file fingerprint and page options; it has no text. */
function insertPageCopy(input: CopyInput, bookId: string, stamp: string): SQL {
	return sql`
		INSERT INTO ${syncBooks} (
			user_id, book_id, origin_user_id, origin_book_id, title, author, file_size, word_count,
			word_position, position_unit, source_sha256, original_format, page_options, tokenizer_version,
			content_rev, text_rev, cover_image, chapters, source, catalog_id, description, language,
			deleted, chapter_status, added_at, updated_at, metadata_updated_at
		)
		SELECT ${input.recipientId}, ${bookId}, origin_user_id, origin_book_id, title, author, file_size, word_count,
			0, 'page', source_sha256, original_format, page_options, tokenizer_version,
			content_rev, text_rev, cover_image, chapters, source, catalog_id, description, language,
			false, 'fetched', ${stamp}::timestamp, ${stamp}::timestamp, ${stamp}::timestamp
		FROM ${syncBooks}
		WHERE user_id = ${input.sourceUserId} AND book_id = ${input.sourceBookId}
		  AND NOT deleted AND position_unit = 'page' AND source_sha256 IS NOT NULL AND series_id IS NULL
		ON CONFLICT (user_id, book_id) DO NOTHING
	`;
}
