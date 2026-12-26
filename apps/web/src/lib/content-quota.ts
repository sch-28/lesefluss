import {
	CONTENT_QUOTA_EXCEEDED,
	type ContentQuota,
	type ContentQuotaExceeded,
	type SyncBook,
	type SyncPushStamps,
} from "@lesefluss/core";
import { and, eq, inArray, is, SQL, sql } from "drizzle-orm";
import type { DbExecutor, Tx } from "~/db";
import { syncBookRevisions, syncBooks, syncCollections, syncGlossaryEntries } from "~/db/schema";
import { blobUsage } from "~/lib/blobs/access";
import { withoutContent } from "~/lib/book-revisions";
import { evictTextOriginals, originalUsage, textOriginalUsage } from "~/lib/originals/usage";

/**
 * Per-account cap on the bytes live `sync_books` rows hold in their blob
 * columns (content, cover, chapters, link ranges), measured server-side with
 * `octet_length`. `file_size` is not used: the client sends it and could claim
 * 0 for anything. Tombstoned rows hold no content and do not count. Shared
 * copies (ADR-0004) count against the recipient. Synced book images
 * (`blobUsage`), original files with their open reservations
 * (`originalUsage`) and live collections' custom pictures count too.
 *
 * 500 MB is a few hundred novels with covers; override with
 * `SYNC_CONTENT_QUOTA_BYTES`.
 */
export const DEFAULT_CONTENT_QUOTA_BYTES = 500 * 1024 * 1024;

export function contentQuotaBytes(): number {
	const fromEnv = Number(process.env.SYNC_CONTENT_QUOTA_BYTES);
	return Number.isSafeInteger(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_CONTENT_QUOTA_BYTES;
}

export class ContentQuotaExceededError extends Error {
	constructor(readonly quota: ContentQuota) {
		super(CONTENT_QUOTA_EXCEEDED);
	}
}

/** @param rejected each refused book's id and the bytes it would have added. */
export function contentQuotaExceededResponse(
	quota: ContentQuota,
	rejected: ReadonlyMap<string, number> = new Map(),
	stamps?: SyncPushStamps,
): Response {
	const body: ContentQuotaExceeded = {
		error: "Storage quota exceeded",
		code: CONTENT_QUOTA_EXCEEDED,
		rejectedContentBookIds: [...rejected.keys()],
		rejectedContentBytes: Object.fromEntries(rejected),
		...quota,
		...(stamps && { stamps }),
	};
	return Response.json(body, { status: 413 });
}

const bytesOf = (column: unknown) => sql<number>`COALESCE(octet_length(${column}), 0)`;
/** jsonb as its text, the form it is served in. */
export const markupBytesOf = (column: unknown) => bytesOf(sql`${column}::text`);

/** `markupBytesOf(syncBooks.markup)`, from the column the trigger keeps. */
const storedMarkupBytes = sql<number>`COALESCE(${syncBooks.markupBytes}, octet_length(${syncBooks.markup}::text), 0)`;

/** What one `sync_books` row counts against the quota. */
export const rowBlobBytes = sql<number>`(${bytesOf(syncBooks.content)} + ${bytesOf(syncBooks.coverImage)} + ${bytesOf(syncBooks.chapters)} + ${bytesOf(syncBooks.linkRanges)} + ${storedMarkupBytes} + ${bytesOf(syncBooks.customCover)})`;

/**
 * Serialises every write that can grow one account's usage, so two concurrent
 * pushes or imports cannot each see room for themselves and together overshoot.
 * Released when the transaction ends; taking it again in the same transaction
 * is harmless.
 */
export async function lockContentQuota(tx: Tx, userId: string): Promise<void> {
	await tx.execute(
		sql`SELECT pg_advisory_xact_lock(hashtextextended(${`content-quota:${userId}`}, 0))`,
	);
}

export async function contentUsage(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({
			used: sql<string>`COALESCE(SUM(${rowBlobBytes}), 0)`,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.deleted, false)));
	return (
		Number(row?.used ?? 0) +
		(await revisionMapBytes(exec, userId)) +
		(await collectionCoverBytes(exec, userId)) +
		(await glossaryImageBytes(exec, userId)) +
		(await blobUsage(exec, userId)) +
		(await originalUsage(exec, userId))
	);
}

async function collectionCoverBytes(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(${bytesOf(syncCollections.coverImage)}), 0)` })
		.from(syncCollections)
		.where(and(eq(syncCollections.userId, userId), eq(syncCollections.deleted, false)));
	return Number(row?.used ?? 0);
}

async function glossaryImageBytes(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(${bytesOf(syncGlossaryEntries.image)}), 0)` })
		.from(syncGlossaryEntries)
		.where(and(eq(syncGlossaryEntries.userId, userId), eq(syncGlossaryEntries.deleted, false)));
	return Number(row?.used ?? 0);
}

/** Maps of the account's own origins: they outlive the text they were pushed with. */
async function revisionMapBytes(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(octet_length(${syncBookRevisions.runs}::text)), 0)` })
		.from(syncBookRevisions)
		.where(eq(syncBookRevisions.originUserId, userId));
	return Number(row?.used ?? 0);
}

/**
 * The account's usage once text books' originals, the quota's lower tier, have
 * made room for `addedBytes`. Nothing is freed when even all of them would not
 * make it fit. The caller holds `lockContentQuota`.
 */
export async function usageMakingRoom(
	tx: Tx,
	userId: string,
	addedBytes: number,
	quotaBytes = contentQuotaBytes(),
): Promise<number> {
	const usedBytes = await contentUsage(tx, userId);
	const over = usedBytes + addedBytes - quotaBytes;
	if (over <= 0 || (await textOriginalUsage(tx, userId)) < over) return usedBytes;
	return usedBytes - (await evictTextOriginals(tx, userId, over));
}

/**
 * Locks the account's quota and throws if `addedBytes` more would exceed it.
 * For writes that add one whole row (article import, share copy).
 */
export async function reserveContentQuota(
	tx: Tx,
	userId: string,
	addedBytes: number,
	quotaBytes = contentQuotaBytes(),
): Promise<void> {
	await lockContentQuota(tx, userId);
	const usedBytes = await usageMakingRoom(tx, userId, addedBytes, quotaBytes);
	if (usedBytes + addedBytes > quotaBytes) {
		throw new ContentQuotaExceededError({ usedBytes, quotaBytes });
	}
}

export function utf8Bytes(value: string | null | undefined): number {
	return value ? Buffer.byteLength(value, "utf8") : 0;
}

/**
 * What `markupBytesOf` will count once compact JSON is stored as jsonb: its
 * text form puts a space after every `:` and `,` outside strings.
 */
export function jsonbTextBytes(json: string | null | undefined): number {
	if (!json) return 0;
	let separators = 0;
	let inString = false;
	for (let i = 0; i < json.length; i++) {
		const c = json[i];
		if (inString) {
			if (c === "\\") i++;
			else if (c === '"') inString = false;
		} else if (c === '"') inString = true;
		else if (c === ":" || c === ",") separators++;
	}
	return utf8Bytes(json) + separators;
}

/** `rowBlobBytes` for a row not yet written. */
export function newRowBlobBytes(row: typeof syncBooks.$inferInsert): number {
	return (
		utf8Bytes(row.content) +
		utf8Bytes(row.coverImage) +
		utf8Bytes(row.chapters) +
		utf8Bytes(row.linkRanges) +
		(row.markup && !is(row.markup, SQL) ? jsonbTextBytes(JSON.stringify(row.markup)) : 0) +
		utf8Bytes(row.customCover)
	);
}

export type StoredBlobBytes = {
	deleted: boolean;
	content: number;
	coverImage: number;
	chapters: number;
	linkRanges: number;
	markup: number;
	customCover: number;
};

const storedTotal = (s: StoredBlobBytes) =>
	s.content + s.coverImage + s.chapters + s.linkRanges + s.markup + s.customCover;

function carriesBlobs(book: SyncBook): boolean {
	return (
		book.content != null ||
		book.coverImage != null ||
		book.chapters != null ||
		book.customCover != null
	);
}

/**
 * The row's blob bytes once this push is merged, mirroring `bookUpsertSet`: a
 * tombstone on either side clears the row, a chapter row stores no body, and an
 * absent field keeps the stored value. Pushed link ranges and markup land only with content.
 *
 * Repeated entries for one book can land in separate upsert statements (one per
 * merge-rule group), so each column is charged its largest candidate rather than
 * trusting any one entry to be the last write.
 */
function bytesAfterMerge(entries: SyncBook[], stored: StoredBlobBytes | undefined): number {
	const live = entries.filter((book) => !book.deleted);
	if (live.length === 0 || stored?.deleted) return 0;
	const largest = (
		field: "content" | "coverImage" | "chapters" | "linkRanges" | "markup",
		kept: number,
	) =>
		Math.max(
			...live.map((book) => {
				if (book.seriesId) return 0;
				const withContentOnly = field === "linkRanges" || field === "markup";
				const pushed = withContentOnly && book.content == null ? null : book[field];
				if (pushed == null) return kept;
				return field === "markup" ? jsonbTextBytes(pushed) : utf8Bytes(pushed);
			}),
		);
	return (
		largest("content", stored?.content ?? 0) +
		largest("coverImage", stored?.coverImage ?? 0) +
		largest("chapters", stored?.chapters ?? 0) +
		largest("linkRanges", stored?.linkRanges ?? 0) +
		largest("markup", stored?.markup ?? 0) +
		// The cover merges on its own revision, so a reset or an older picture may not land: never credit it.
		Math.max(
			stored?.customCover ?? 0,
			...live.map((book) => (book.customCover ? utf8Bytes(book.customCover) : 0)),
		)
	);
}

/**
 * Which pushed books must have their content left out to stay within the
 * quota, with the bytes each would have added, and the usage after the push. Books that free or keep space are
 * applied first, so a push that deletes one book and adds another nets out;
 * growing books are then admitted in payload order while they fit. Updating a
 * book's stored content counts only the difference.
 */
export function planContentQuota(
	books: SyncBook[],
	stored: ReadonlyMap<string, StoredBlobBytes>,
	usedBytes: number,
	quotaBytes: number,
	addedBytes: ReadonlyMap<string, number> = new Map(),
): { rejected: Map<string, number>; usedBytes: number } {
	const entriesById = Map.groupBy(books, (book) => book.bookId);
	let projected = usedBytes;
	const growing: { bookId: string; delta: number }[] = [];
	for (const [bookId, entries] of entriesById) {
		const before = stored.get(bookId);
		const delta =
			bytesAfterMerge(entries, before) -
			(before && !before.deleted ? storedTotal(before) : 0) +
			(addedBytes.get(bookId) ?? 0);
		if (delta <= 0) projected += delta;
		else growing.push({ bookId, delta });
	}
	const rejected = new Map<string, number>();
	for (const { bookId, delta } of growing) {
		if (projected + delta <= quotaBytes) projected += delta;
		else rejected.set(bookId, delta);
	}
	return { rejected, usedBytes: projected };
}

/** A refused book keeps none of its blobs, nor what describes the refused text. */
function withoutRejectedContent(book: SyncBook): SyncBook {
	return {
		...withoutContent(book),
		coverImage: undefined,
		customCover: undefined,
		customCoverUpdatedAt: undefined,
	};
}

/**
 * Applies the quota to a sync push. The caller must hold `lockContentQuota`
 * for the whole push transaction, so the upsert writes under the same check.
 *
 * `addedBytes` is what else a book's content brings along when it lands (the
 * map of a revision it introduces), charged to that book.
 *
 * Text books' originals give way first: the plan counts them as free, and as
 * many as the admitted books need are freed.
 *
 * A rejected book is still upserted, minus its content, so its position,
 * metadata and highlights keep syncing. A server row without content is skipped
 * by other devices' pull, so it never shows up there as an empty book.
 */
export async function fitPushToContentQuota(
	tx: Tx,
	userId: string,
	books: SyncBook[],
	addedBytes: ReadonlyMap<string, number> = new Map(),
	quotaBytes = contentQuotaBytes(),
): Promise<{ books: SyncBook[]; rejected: Map<string, number>; quota: ContentQuota }> {
	const usedBytes = await contentUsage(tx, userId);
	const yielding = await textOriginalUsage(tx, userId);
	const relevantIds = books.filter((b) => b.deleted || carriesBlobs(b)).map((b) => b.bookId);
	if (relevantIds.length === 0) {
		return {
			books,
			rejected: new Map(),
			quota: { usedBytes, quotaBytes, yieldingBytes: yielding },
		};
	}

	const rows = await tx
		.select({
			bookId: syncBooks.bookId,
			deleted: syncBooks.deleted,
			content: bytesOf(syncBooks.content),
			coverImage: bytesOf(syncBooks.coverImage),
			chapters: bytesOf(syncBooks.chapters),
			linkRanges: bytesOf(syncBooks.linkRanges),
			markup: storedMarkupBytes,
			customCover: bytesOf(syncBooks.customCover),
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), inArray(syncBooks.bookId, relevantIds)));
	const stored = new Map(
		rows.map((r) => [
			r.bookId,
			{
				deleted: r.deleted,
				content: Number(r.content),
				coverImage: Number(r.coverImage),
				chapters: Number(r.chapters),
				linkRanges: Number(r.linkRanges),
				markup: Number(r.markup),
				customCover: Number(r.customCover),
			},
		]),
	);
	const relevant = new Set(relevantIds);
	const plan = planContentQuota(
		books.filter((b) => relevant.has(b.bookId)),
		stored,
		usedBytes - yielding,
		quotaBytes,
		addedBytes,
	);
	const grown = plan.usedBytes - (usedBytes - yielding);
	const freed = await evictTextOriginals(
		tx,
		userId,
		Math.min(grown, plan.usedBytes + yielding - quotaBytes),
	);
	return {
		books: books.map((book) =>
			plan.rejected.has(book.bookId) ? withoutRejectedContent(book) : book,
		),
		rejected: plan.rejected,
		quota: {
			usedBytes: plan.usedBytes + yielding - freed,
			quotaBytes,
			yieldingBytes: yielding - freed,
		},
	};
}
