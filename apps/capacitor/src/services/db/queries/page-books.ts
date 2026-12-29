import {
	DEFAULT_PAGE_OPTIONS,
	type PageDirection,
	type PageOptions,
	POSITIONS_PER_PAGE,
	storedPageOptions,
	type WordPosition,
	wordPos,
} from "@lesefluss/core";
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { pageCountOf } from "../../page-books";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type Book, bookmarks, books, type Highlight, highlights, pageMarks } from "../schema";
import { getBookmarksByBook } from "./bookmarks";
import { getBook, markFirstSitting, nextPositionRevision, updateBook } from "./books";
import { getHighlightsByBook } from "./highlights";

// SQLite takes at most 999 bound parameters.
const IDS_PER_QUERY = 500;

/**
 * The live page book a picked file belongs to: the same fingerprint, and no file
 * here yet. A tombstone never matches, and neither does a book that has a file.
 */
export async function findPageBookBySource(sourceSha256: string): Promise<Book | null> {
	const [row] = await db
		.select()
		.from(books)
		.where(
			and(
				eq(books.deleted, false),
				eq(books.positionUnit, "page"),
				eq(books.sourceSha256, sourceSha256),
				isNull(books.filePath),
			),
		)
		.orderBy(asc(books.addedAt), asc(books.id))
		.limit(1);
	return row ?? null;
}

/** A live book of any kind that already has the picked file: adding it again would make a second copy. */
export async function findBookCopy(sourceSha256: string): Promise<Book | null> {
	const [row] = await db
		.select()
		.from(books)
		.where(
			and(
				eq(books.deleted, false),
				eq(books.sourceSha256, sourceSha256),
				isNotNull(books.filePath),
			),
		)
		.orderBy(asc(books.addedAt), asc(books.id))
		.limit(1);
	return row ?? null;
}

export type AttachedFile = { filePath: string; sha256: string; format: string };

/**
 * Names a kept file on the page book it was picked for. Lands only on a live row
 * with no file and this fingerprint, so an attached file is never replaced, and
 * touches neither the position nor its revision.
 */
export async function attachPageBookFile(
	id: string,
	file: AttachedFile,
	sourceSha256: string,
): Promise<boolean> {
	await db
		.update(books)
		.set({
			filePath: file.filePath,
			originalSha256: file.sha256,
			originalFormat: sql`coalesce(${books.originalFormat}, ${file.format})`,
		})
		.where(
			and(
				eq(books.id, id),
				eq(books.deleted, false),
				isNull(books.filePath),
				eq(books.sourceSha256, sourceSha256),
			),
		);
	const row = await getBook(id);
	return !!row && !row.deleted && row.filePath === file.filePath;
}

/**
 * `attachPageBookFile` for a book with no fingerprint: the file's becomes it.
 * Lands only while the row still has neither, so a fingerprint that synced in
 * meanwhile wins and the file is refused.
 */
export async function adoptPageBookFile(
	id: string,
	file: AttachedFile,
	sourceSha256: string,
): Promise<boolean> {
	await db
		.update(books)
		.set({
			filePath: file.filePath,
			originalSha256: file.sha256,
			originalFormat: sql`coalesce(${books.originalFormat}, ${file.format})`,
			sourceSha256,
		})
		.where(
			and(
				eq(books.id, id),
				eq(books.deleted, false),
				isNull(books.filePath),
				isNull(books.sourceSha256),
			),
		);
	const row = await getBook(id);
	return (
		!!row && !row.deleted && row.filePath === file.filePath && row.sourceSha256 === sourceSha256
	);
}

/** A fingerprint proven by reading the whole file, set only on a book that has none yet. */
export async function setPageBookFingerprint(id: string, sourceSha256: string): Promise<void> {
	await db
		.update(books)
		.set({ sourceSha256 })
		.where(and(eq(books.id, id), eq(books.deleted, false), isNull(books.sourceSha256)));
}

/** What a device saw of a page book's file in the user's storage. */
export type SeenFile = { pageCount: number; size: number | null };

/** `pages`: the book now counts the file's pages, at position revision `revision`; `file`: only its bytes are others; `same`: the book's file. */
export type ReplacedFile =
	| { kind: "pages"; revision: number }
	| { kind: "file" }
	| { kind: "same" };

/**
 * A page book takes on the file that replaced its own at the same path in the
 * user's storage: its page count, no fingerprint until the new file proves
 * one, and the same page, or the last when the file ends before it. The
 * revision goes up by one and no more: over the server's row of the old file,
 * under any reading done since on another device. Null when the book is gone
 * or has a file on this device.
 */
export async function adoptReplacedPageFile(
	id: string,
	{ pageCount, size }: SeenFile,
): Promise<ReplacedFile | null> {
	if (pageCount < 1) return null;
	for (let attempt = 0; attempt < 3; attempt++) {
		const row = await getBook(id);
		if (!row || row.deleted || row.positionUnit !== "page" || row.filePath) return null;
		const hasOtherPages = pageCountOf(row) !== pageCount;
		const isOtherFile = size !== null && row.sourceSize !== null && row.sourceSize !== size;
		if (!hasOtherPages && !isOtherFile) {
			if (size !== null && row.sourceSize === null) await rememberSourceSize(id, size);
			return { kind: "same" };
		}
		const revision = row.updatedAt + (hasOtherPages ? 1 : 0);
		await db
			.update(books)
			.set({
				sourceSha256: null,
				sourceReplaced: true,
				sourceSize: size,
				...(hasOtherPages && {
					wordCount: pageCount * POSITIONS_PER_PAGE,
					wordPosition: positionWithin(row.wordPosition, pageCount),
					updatedAt: revision,
				}),
			})
			.where(
				and(
					eq(books.id, id),
					eq(books.deleted, false),
					isNull(books.filePath),
					eq(books.updatedAt, row.updatedAt),
					eq(books.wordCount, row.wordCount),
				),
			);
		const now = await getBook(id);
		// A save or a pull that landed in between is read again and kept.
		if (now?.updatedAt === revision && pageCountOf(now) === pageCount && now.sourceReplaced)
			return hasOtherPages ? { kind: "pages", revision } : { kind: "file" };
	}
	return null;
}

const positionWithin = (position: WordPosition, pageCount: number) =>
	position < pageCount * POSITIONS_PER_PAGE
		? position
		: wordPos((pageCount - 1) * POSITIONS_PER_PAGE);

/** The size to tell a replaced file by later, on a book that has none yet. */
async function rememberSourceSize(id: string, size: number): Promise<void> {
	await db
		.update(books)
		.set({ sourceSize: size })
		.where(and(eq(books.id, id), isNull(books.sourceSize)));
}

/** The connection's own page books read from the storage, not from a file on this device. */
export function listStreamedPageBooks(connectorId: string) {
	return db
		.select({ id: books.id, sourcePath: books.sourcePath, sourceSize: books.sourceSize })
		.from(books)
		.where(
			and(
				eq(books.sourceConnectorId, connectorId),
				eq(books.deleted, false),
				eq(books.isCopy, false),
				eq(books.positionUnit, "page"),
				isNull(books.filePath),
			),
		);
}

/** Own page books read from the user's storage whose file has no fingerprint yet, oldest first. */
export async function listUnfingerprintedStorageBooks(): Promise<
	{ id: string; connectorId: string }[]
> {
	const rows = await db
		.select({ id: books.id, connectorId: books.sourceConnectorId, path: books.sourcePath })
		.from(books)
		.where(
			and(
				eq(books.deleted, false),
				eq(books.positionUnit, "page"),
				eq(books.isCopy, false),
				isNull(books.sourceSha256),
			),
		)
		.orderBy(asc(books.addedAt), asc(books.id));
	return rows.flatMap((r) =>
		r.connectorId && r.path ? [{ id: r.id, connectorId: r.connectorId }] : [],
	);
}

/** Two library entries of one file; `keep` is the same on every device, so two merges never drop both. */
export type PageBookPair = { keep: Book; drop: Book };

export const isMergeable = (a: Book, b: Book) =>
	!a.deleted &&
	!b.deleted &&
	a.id !== b.id &&
	a.positionUnit === "page" &&
	b.positionUnit === "page" &&
	!!a.sourceSha256 &&
	a.sourceSha256 === b.sourceSha256 &&
	a.wordCount === b.wordCount;

const keepsFirst = (a: Book, b: Book) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1);

export function duplicatePageBooks(list: readonly Book[]): PageBookPair[] {
	const bySource = new Map<string, Book[]>();
	for (const book of list) {
		if (book.deleted || book.positionUnit !== "page" || !book.sourceSha256) continue;
		const key = `${book.sourceSha256}:${book.wordCount}`;
		bySource.set(key, [...(bySource.get(key) ?? []), book]);
	}
	return [...bySource.values()].flatMap((group) => {
		const [keep, ...rest] = [...group].sort(keepsFirst);
		return rest.map((drop) => ({ keep, drop }));
	});
}

/**
 * Carries `drop`'s reading over to `keep`: the further place, the earliest
 * finish and first sitting, its bookmarks, drawings and highlights, and its
 * file when `keep` has none.
 * Deletes nothing: the caller removes `drop` only after this returned true, so a
 * crash on the way leaves the duplicate, never a lost place.
 *
 * `mergedElsewhere`: another device already merged the pair and the server
 * checked its target, so the order is not re-decided, and the place keeps the
 * revision of the reading it carries: stamped with this pull's time it would
 * outrank reading the merging device did on `keep` since.
 */
export async function carryPageBookInto(
	keepId: string,
	dropId: string,
	{ mergedElsewhere = false } = {},
): Promise<boolean> {
	const [keep, drop] = await Promise.all([getBook(keepId), getBook(dropId)]);
	if (!keep || !drop || !isMergeable(keep, drop)) return false;
	if (!mergedElsewhere && keepsFirst(keep, drop) > 0) return false;

	if (drop.wordPosition > keep.wordPosition) {
		const lastRead = Math.max(keep.lastRead ?? 0, drop.lastRead ?? 0);
		const updatedAt = mergedElsewhere
			? Math.max(drop.updatedAt, keep.updatedAt + 1)
			: nextPositionRevision(Date.now(), Math.max(keep.updatedAt, drop.updatedAt));
		await updateBook(
			keepId,
			{ wordPosition: drop.wordPosition, updatedAt, ...(lastRead > 0 && { lastRead }) },
			serverNow(),
			{ onlyIf: and(eq(books.updatedAt, keep.updatedAt), eq(books.deleted, false)) },
		);
		const after = await getBook(keepId);
		if (after?.wordPosition !== drop.wordPosition) return false;
	}
	if (drop.finishedAt != null) {
		await db
			.update(books)
			.set({ finishedAt: drop.finishedAt })
			.where(
				and(
					eq(books.id, keepId),
					or(isNull(books.finishedAt), gt(books.finishedAt, drop.finishedAt)),
				),
			);
	}
	if (drop.firstSittingAt != null) await markFirstSitting(keepId, drop.firstSittingAt);

	const kept = new Set((await getBookmarksByBook(keepId)).map((b) => b.word));
	const now = serverNow();
	const carried = (await getBookmarksByBook(dropId))
		.filter((b) => !kept.has(b.word))
		// Derived from the dropped bookmark, so the other device's merge writes the same row.
		.map((b) => ({ ...b, id: `m-${b.id}`.slice(0, 64), bookId: keepId, updatedAt: now }));
	if (carried.length > 0) await db.insert(bookmarks).values(carried).onConflictDoNothing();
	await moveHighlights(keepId, dropId);
	// Same ids, one stamp above their own: the server's last-write-wins moves them to `keep`, and
	// every device that runs this merge lands on the same rows.
	await db
		.update(pageMarks)
		.set({ bookId: keepId, updatedAt: sql`${pageMarks.updatedAt} + 1`, pushedAt: null })
		.where(eq(pageMarks.bookId, dropId));

	if (!keep.filePath && drop.filePath) {
		await db
			.update(books)
			.set({
				filePath: drop.filePath,
				originalSha256: drop.originalSha256,
				originalFormat: sql`coalesce(${books.originalFormat}, ${drop.originalFormat})`,
			})
			.where(and(eq(books.id, keepId), isNull(books.filePath)));
	}
	return true;
}

const highlightRange = (h: Highlight) =>
	`${h.startWord}:${h.startCharInWord}:${h.endWord}:${h.endCharInWord}`;

/** A highlight `keep` already has over the same words stays behind and goes with `drop`. */
async function moveHighlights(keepId: string, dropId: string): Promise<void> {
	const kept = new Set((await getHighlightsByBook(keepId)).map(highlightRange));
	const moving = (await getHighlightsByBook(dropId))
		.filter((h) => !kept.has(highlightRange(h)))
		.map((h) => h.id);
	for (let i = 0; i < moving.length; i += IDS_PER_QUERY) {
		await db
			.update(highlights)
			.set({ bookId: keepId })
			.where(inArray(highlights.id, moving.slice(i, i + IDS_PER_QUERY)));
	}
}

/**
 * The reader's own page options for a book, stamped above whatever this device
 * holds so the pick always lands and outranks the file's hint. Never touches the
 * position or its revision.
 */
export async function setPageOptions(
	id: string,
	options: PageOptions,
	occurredAt: number = serverNow(),
): Promise<void> {
	await db
		.update(books)
		.set({
			pageOptions: JSON.stringify(storedPageOptions(options)),
			pageOptionsUpdatedAt: sql`max(${books.pageOptionsUpdatedAt} + 1, ${occurredAt})`,
		})
		.where(eq(books.id, id));
}

/**
 * The file's own direction as the default, unstamped like the import's hint: lands
 * only where nothing is set yet, so neither the reader's pick nor a synced one is
 * ever replaced.
 */
export async function keepPageDirectionHint(id: string, direction: PageDirection): Promise<void> {
	const options: PageOptions = { ...DEFAULT_PAGE_OPTIONS, direction };
	await db
		.update(books)
		.set({ pageOptions: JSON.stringify(options) })
		.where(and(eq(books.id, id), isNull(books.pageOptions), eq(books.pageOptionsUpdatedAt, 0)));
}
