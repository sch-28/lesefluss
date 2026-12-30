import type {
	Chapter as ImportChapter,
	ImportImage,
	ImportImageAnchor,
	ImportLink,
} from "@lesefluss/book-import";
import type { OpfSeries } from "@lesefluss/book-import/parsers/opf-series";
import {
	byteRangeToWordRange,
	MAX_SYNCED_CONTENT_BYTES,
	type SerializedWordIndex,
	tokenizerVersionOf,
	WordIndex,
	type WordPosition,
	wordPos,
} from "@lesefluss/core";
import {
	and,
	asc,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	ne,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { log } from "../../../utils/log";
import { clearPendingPosition } from "../../pending-position";
import { touchBookText } from "../../search/text-index-signals";
import type { BookMergeUpdate } from "../../sync/book-merge";
import { serverClockOffset, serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { appendLongText, LONG_TEXT_CHUNK, type LongTextExecutor, readLongText } from "../long-text";
import { revisionsWithSameText } from "../same-text-revisions";
import {
	type Book,
	type BookContent,
	type BookImage,
	bookBlobs,
	bookContent,
	bookCustomCovers,
	bookImages,
	bookmarks,
	bookPageMaps,
	books,
	type Chapter,
	deviceBookRevisions,
	droppedSources,
	glossaryEntries,
	highlights,
	type ImageAnchor,
	type LinkRange,
	type NewBook,
	type NewBookImage,
	originalUploads,
	ownPositionRevisions,
	pageMarks,
	readingGoals,
	readingSessions,
} from "../schema";
import { handOverEntryLinks, reviveEntriesOfBook } from "./collection-entries";
import { deleteSeriesEmptiedByBook } from "./collections";
import { takeServerCustomCover } from "./covers";
import { handOverOriginalUpload } from "./original-uploads";

/** Reader-editable columns, the ones `metadata_updated_at` is the revision of. */
const METADATA_COLUMNS = [
	"description",
	"language",
	"status",
	"rating",
	"review",
	"tags",
	"hideFromProfile",
] as const satisfies readonly (keyof NewBook)[];

/** The book-level series, the columns `series_updated_at` is the revision of. */
const SERIES_COLUMNS = [
	"seriesName",
	"seriesIndex",
	"seriesVolume",
] as const satisfies readonly (keyof NewBook)[];

/** The production drizzle proxy as a chunked-column executor (see long-text.ts). */
export const longText: LongTextExecutor = {
	run: (q) => db.run(q),
	get: (q) => db.get(q) as Promise<unknown[] | undefined>,
};

/**
 * Fetch standalone books for the library grid (metadata only) ordered by most
 * recently read. Chapter rows (`series_id IS NOT NULL`) are excluded — they
 * surface in the UI via their parent series card, not as standalone books.
 *
 * For sync (which needs to see chapter rows too), use `getBooksForSync()`.
 */
export async function getBooks(): Promise<Book[]> {
	return db
		.select()
		.from(books)
		.where(and(eq(books.deleted, false), isNull(books.seriesId)))
		.orderBy(desc(books.lastRead), desc(books.addedAt));
}

/**
 * Fetch all non-deleted books including series chapters.
 */
export async function getAllBooks(): Promise<Book[]> {
	return db.select().from(books).where(eq(books.deleted, false));
}

/**
 * Fetch all books including tombstones — used by the sync push so deletions propagate.
 */
export async function getBooksForSync(): Promise<Book[]> {
	return db.select().from(books);
}

/**
 * The cover each book shows: the one the reader picked, else the file's. Returns a
 * map of bookId → base64 data URL. Reads only the cover columns, never the text.
 */
export async function getBookCovers(): Promise<Map<string, string>> {
	const rows = await db
		.select({
			bookId: books.id,
			customCover: bookCustomCovers.image,
			coverImage: bookContent.coverImage,
		})
		.from(books)
		.leftJoin(bookContent, eq(bookContent.bookId, books.id))
		.leftJoin(bookCustomCovers, eq(bookCustomCovers.bookId, books.id));

	const map = new Map<string, string>();
	for (const row of rows) {
		const cover = row.customCover ?? row.coverImage;
		if (cover) map.set(row.bookId, cover);
	}
	return map;
}

/**
 * Fetch a single book's metadata by id.
 */
export async function getBook(id: string): Promise<Book | undefined> {
	const rows = await db.select().from(books).where(eq(books.id, id));
	return rows[0];
}

/**
 * Fetch a book previously imported from the catalog by its catalog id
 * (e.g. "gutenberg:1342", "se:mary-shelley/frankenstein").
 * Used for idempotent re-imports and for linking Explore → Library.
 */
export async function getBookByCatalogId(catalogId: string): Promise<Book | null> {
	const rows = await db
		.select()
		.from(books)
		.where(and(eq(books.catalogId, catalogId), eq(books.deleted, false)));
	return rows[0] ?? null;
}

/**
 * Every path of one connection this library has had a book for or skips
 * (deleted books, files linked to another book): a watched folder adds only
 * files beyond these.
 */
export async function getSourcePathsSeen(sourceConnectorId: string): Promise<Set<string>> {
	const [rows, dropped] = await Promise.all([
		db
			.select({ sourcePath: books.sourcePath })
			.from(books)
			.where(eq(books.sourceConnectorId, sourceConnectorId)),
		db
			.select({ sourcePath: droppedSources.sourcePath })
			.from(droppedSources)
			.where(eq(droppedSources.connectorId, sourceConnectorId)),
	]);
	return new Set([...rows, ...dropped].flatMap((r) => (r.sourcePath ? [r.sourcePath] : [])));
}

export type SourcePair = { connectorId: string; sourcePath: string };

/** Old Android SQLite binds at most 999 parameters per statement; two per row. */
const SKIPPED_PER_INSERT = 400;

/**
 * Paths a watched folder skips from now on: a book deleted anywhere, or a file
 * that links to no book of its own here.
 */
export async function rememberSkippedSources(pairs: readonly SourcePair[]): Promise<void> {
	for (let i = 0; i < pairs.length; i += SKIPPED_PER_INSERT) {
		await db
			.insert(droppedSources)
			.values(pairs.slice(i, i + SKIPPED_PER_INSERT).map((p) => ({ ...p })))
			.onConflictDoNothing();
	}
}

/** Never fails the delete: without it a watched folder may only add the file again. */
async function rememberDroppedSource(id: string): Promise<void> {
	try {
		await insertDroppedSource(id);
	} catch {}
}

async function insertDroppedSource(id: string): Promise<void> {
	const [row] = await db
		.select({ connectorId: books.sourceConnectorId, sourcePath: books.sourcePath })
		.from(books)
		.where(eq(books.id, id));
	if (!row?.connectorId || !row.sourcePath) return;
	await db
		.insert(droppedSources)
		.values({ connectorId: row.connectorId, sourcePath: row.sourcePath })
		.onConflictDoNothing();
}

/** The live books imported from one connection, by the path inside it: an import of the same path again is a copy. */
export async function getBookIdsBySource(sourceConnectorId: string): Promise<Map<string, string>> {
	const rows = await db
		.select({ id: books.id, sourcePath: books.sourcePath })
		.from(books)
		.where(and(eq(books.sourceConnectorId, sourceConnectorId), eq(books.deleted, false)));
	return new Map(rows.flatMap((r) => (r.sourcePath ? [[r.sourcePath, r.id] as const] : [])));
}

/**
 * Fetch book content (plain text, cover, chapters) by book id.
 * Returns undefined if the book or its content doesn't exist.
 *
 * `content` is read in chunks so a large book doesn't cross the Capacitor bridge
 * as one giant string (see long-text.ts). `wordIndex` is omitted here; callers
 * that need it use `loadBookWordIndex`, and folding it in would double the
 * chunked read for nothing.
 */
export async function getBookContent(id: string): Promise<BookContent | undefined> {
	const rows = await db
		.select({
			bookId: bookContent.bookId,
			coverImage: bookContent.coverImage,
			chapters: bookContent.chapters,
			linkRanges: bookContent.linkRanges,
			imageAnchors: bookContent.imageAnchors,
			importReport: bookContent.importReport,
		})
		.from(bookContent)
		.where(eq(bookContent.bookId, id));
	const row = rows[0];
	if (!row) return undefined;
	const read = (column: typeof bookContent.content | typeof bookContent.markup) =>
		readLongText(longText, bookContent, column, bookContent.bookId, id);
	const content = await read(bookContent.content);
	if (content === null) return undefined;
	return { ...row, content, markup: await read(bookContent.markup), wordIndex: null };
}

/** A book's stored chapters without its text, for a view that never reads the text. */
export async function getBookChapters(id: string): Promise<Chapter[]> {
	const [row] = await db
		.select({ chapters: bookContent.chapters })
		.from(bookContent)
		.where(eq(bookContent.bookId, id));
	return parseChapters(row?.chapters ?? null);
}

/**
 * Load and deserialize the persisted WordIndex blob for a book.
 *
 * Returns null when the blob is missing — happens for pre-Release-N books that
 * haven't been backfilled yet, or for `chapter_status != 'fetched'` rows that
 * have no content row. Callers should treat null as "not ready, retry later"
 * rather than as an empty book.
 *
 * Falls back to rebuilding from `content` if the blob is missing but content
 * exists — covers the brief window between import and the inline backfill on
 * commit, plus any corruption recovery.
 */
export async function loadBookWordIndex(id: string): Promise<WordIndex | null> {
	const content = await readLongText(
		longText,
		bookContent,
		bookContent.content,
		bookContent.bookId,
		id,
	);
	if (content === null) return null;
	// Oversized books store word_index = NULL (see commitBookContent); rebuild here.
	const wiJson = await readLongText(
		longText,
		bookContent,
		bookContent.wordIndex,
		bookContent.bookId,
		id,
	);
	if (wiJson) {
		try {
			return WordIndex.deserialize(JSON.parse(wiJson) as SerializedWordIndex, content);
		} catch {
			// Fall through to rebuild from content.
		}
	}
	const [row] = await db
		.select({ tokenizerVersion: books.tokenizerVersion })
		.from(books)
		.where(eq(books.id, id));
	return WordIndex.build(content, tokenizerVersionOf(row?.tokenizerVersion));
}

/** The stored WordIndex JSON as written, without parsing or rebuilding it. */
export function getBookWordIndexJson(id: string): Promise<string | null> {
	return readLongText(longText, bookContent, bookContent.wordIndex, bookContent.bookId, id);
}

/** A JSON-array column, or an empty array when null or unparseable. */
function parseJsonColumn<T>(raw: string | null): T[] {
	if (!raw) return [];
	try {
		return JSON.parse(raw) as T[];
	} catch {
		return [];
	}
}

export function parseChapters(raw: string | null): Chapter[] {
	return parseJsonColumn(raw);
}

export function parseLinkRanges(raw: string | null): LinkRange[] {
	return parseJsonColumn(raw);
}

export function parseImageAnchors(raw: string | null): ImageAnchor[] {
	return parseJsonColumn(raw);
}

/** Every body image of a book, metadata only: the base64 column is left out so
 *  the reader can size and place figures without loading megabytes up front. */
export async function getBookImages(bookId: string): Promise<Omit<BookImage, "data">[]> {
	const blobs = await db
		.select({
			bookId: bookBlobs.bookId,
			key: bookBlobs.sha256,
			mime: bookBlobs.mime,
			width: bookBlobs.width,
			height: bookBlobs.height,
			isLineArt: bookBlobs.isLineArt,
		})
		.from(bookBlobs)
		.where(eq(bookBlobs.bookId, bookId));
	const rows = await db
		.select({
			bookId: bookImages.bookId,
			key: bookImages.key,
			mime: bookImages.mime,
			width: bookImages.width,
			height: bookImages.height,
			isLineArt: bookImages.isLineArt,
		})
		.from(bookImages)
		.where(eq(bookImages.bookId, bookId));
	return blobs.length ? [...rows, ...blobs] : rows;
}

/** One image's payload as a data URL, or null when it isn't stored on this device. */
export async function getBookImageData(bookId: string, key: string): Promise<string | null> {
	const rows = await db
		.select({ mime: bookImages.mime, data: bookImages.data })
		.from(bookImages)
		.where(and(eq(bookImages.bookId, bookId), eq(bookImages.key, key)));
	const row = rows[0];
	return row ? `data:${row.mime};base64,${row.data}` : null;
}

type BookContentColumns = {
	coverImage: string | null;
	chapters: string | null;
	linkRanges: string | null;
	imageAnchors: string | null;
	/** Serialized WordIndex, or null for oversized books (rebuilt on open). */
	wordIndexJson: string | null;
	/** Serialized book format markup; absent for a book the legacy importer made. */
	markup?: string | null;
	/** Serialized `ImportReport`; only the book-format importer writes one. */
	importReport?: string | null;
};

/**
 * Single writer for a book + its content row. Owns the chunked-write and
 * atomicity invariant so both import paths share it.
 *
 * `content` and `wordIndex` can each be tens of MB; writing them in one insert
 * OOMs the Capacitor bridge (see long-text.ts). When everything fits one bridge
 * chunk we keep the plain single insert (the common path, unchanged). Otherwise
 * we seed the row with the small columns and append the large ones in chunks.
 *
 * The `books` row goes in last: a page closed mid-import leaves only a content
 * row no book points to, never a book with half its text, and
 * `deleteOrphanedContentRows` clears it on the next start. On a failure both
 * rows are deleted here.
 */
async function commitBookContent(
	book: NewBook,
	content: string,
	cols: BookContentColumns,
): Promise<void> {
	const { coverImage, chapters, linkRanges, imageAnchors, wordIndexJson } = cols;
	const markup = cols.markup ?? null;
	const importReport = cols.importReport ?? null;
	const fitsOneChunk =
		content.length <= LONG_TEXT_CHUNK &&
		(wordIndexJson?.length ?? 0) <= LONG_TEXT_CHUNK &&
		(markup?.length ?? 0) <= LONG_TEXT_CHUNK;

	try {
		if (fitsOneChunk) {
			await db.insert(bookContent).values({
				bookId: book.id,
				content,
				coverImage,
				chapters,
				wordIndex: wordIndexJson,
				linkRanges,
				imageAnchors,
				markup,
				importReport,
			});
		} else {
			await db.insert(bookContent).values({
				bookId: book.id,
				content: "",
				coverImage,
				chapters,
				wordIndex: wordIndexJson === null ? null : "",
				linkRanges,
				imageAnchors,
				markup: markup === null ? null : "",
				importReport,
			});
			await appendLongText(
				longText,
				bookContent,
				bookContent.content,
				bookContent.bookId,
				book.id,
				content,
			);
			if (wordIndexJson !== null) {
				await appendLongText(
					longText,
					bookContent,
					bookContent.wordIndex,
					bookContent.bookId,
					book.id,
					wordIndexJson,
				);
			}
			if (markup !== null) {
				await appendLongText(
					longText,
					bookContent,
					bookContent.markup,
					bookContent.bookId,
					book.id,
					markup,
				);
			}
		}
		await db.insert(books).values(book);
		touchBookText(book.id);
	} catch (err) {
		await db
			.delete(bookContent)
			.where(eq(bookContent.bookId, book.id))
			.catch(() => {});
		await db
			.delete(books)
			.where(eq(books.id, book.id))
			.catch(() => {});
		throw err;
	}
}

/**
 * Write a book's image anchors after the fact (an EPUB imported before images
 * were captured). Only `book_content` changes: the text, word index and every
 * position stay as they are, and `books.updated_at` does not move, so sync
 * sees nothing. An empty list is written as `[]`, which marks the book as
 * checked so it is not re-parsed on every open.
 */
export async function setBookImageAnchors(
	bookId: string,
	anchors: readonly ImportImageAnchor[],
	wi: WordIndex,
): Promise<string> {
	return writeImageAnchors(bookId, toDbAnchors(wi, anchors));
}

/** Anchors already placed on the book's words. Returns the stored JSON. */
export async function writeImageAnchors(
	bookId: string,
	anchors: readonly ImageAnchor[],
): Promise<string> {
	const json = JSON.stringify(anchors);
	await db.update(bookContent).set({ imageAnchors: json }).where(eq(bookContent.bookId, bookId));
	return json;
}

function toDbAnchors(wi: WordIndex, anchors: readonly ImportImageAnchor[]): ImageAnchor[] {
	return anchors.map((a) => ({
		word: wi.wordAtOrAfter(a.startByte),
		key: a.key,
		alt: a.alt,
	}));
}

function yieldToEventLoop(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Write a book's image rows after the book itself is committed. One statement
 * per image: a row can be a megabyte of base64, and the bridge serialises each
 * call's params as a whole (see long-text.ts). The yield keeps the UI painting
 * between statements. The book is re-checked before every row so a delete
 * that races the write stops it, leaving at most one orphan row. Returns how
 * many rows were written; `onWritten` fires after each so the reader can
 * refresh while a long book is still landing.
 */
export async function addBookImages(
	bookId: string,
	images: readonly ImportImage[],
	onWritten?: (count: number) => void | Promise<void>,
): Promise<number> {
	let written = 0;
	for (const row of toImageRows(bookId, images)) {
		await yieldToEventLoop();
		const book = await getBook(bookId);
		if (!book || book.deleted) break;
		// The import's background write and a repair can race on the same key.
		await db.insert(bookImages).values(row).onConflictDoNothing();
		written++;
		await onWritten?.(written);
	}
	return written;
}

function toImageRows(bookId: string, images: readonly ImportImage[]): NewBookImage[] {
	return images.map((img) => ({
		bookId,
		key: img.key,
		mime: img.mime,
		width: img.width,
		height: img.height,
		isLineArt: img.isLineArt,
		data: img.dataUrl.slice(img.dataUrl.indexOf(",") + 1),
	}));
}

/** Serialize the WordIndex unless the book is too large to sync. Oversized books
 *  store word_index = NULL and rebuild it on open, avoiding a ~100MB chunked blob. */
function wordIndexJsonFor(book: NewBook, wi: WordIndex): string | null {
	return (book.size ?? 0) > MAX_SYNCED_CONTENT_BYTES ? null : JSON.stringify(wi.serialize());
}

/** An import's chapters and links as stored: JSON over the words of `wi`, null when there are none. */
export function importedWordColumns(
	wi: WordIndex,
	importChapters?: readonly ImportChapter[] | null,
	importLinks?: readonly ImportLink[] | null,
): { chapters: string | null; linkRanges: string | null } {
	const chapters: Chapter[] = (importChapters ?? []).map((ch) => ({
		title: ch.title,
		startWord: wi.firstShownWord(ch.startByte),
		...(ch.level && { level: ch.level }),
	}));
	const links: LinkRange[] = (importLinks ?? []).map((l) => ({
		href: l.href,
		...byteRangeToWordRange(wi, l.startByte, l.endByte),
	}));
	return {
		chapters: chapters.length ? JSON.stringify(chapters) : null,
		linkRanges: links.length ? JSON.stringify(links) : null,
	};
}

/**
 * Insert a new book with its content. The id (8-char hex) is part of the book param.
 */
export async function addBookWithContent(
	book: NewBook,
	content: string,
	coverImage?: string | null,
	importChapters?: ImportChapter[] | null,
	importLinks?: ImportLink[] | null,
	/** Positions of body images; the rows themselves follow via `addBookImages`.
	 *  Null only when the format carries no images at all. */
	importImageAnchors?: ImportImageAnchor[] | null,
	/** Serialized book format markup over `content`; only the book-format importer has one. */
	markupJson?: string | null,
	importReportJson?: string | null,
): Promise<string> {
	// Build WordIndex once at import so chapter + link byte offsets convert to
	// word offsets in the same pass + the serialized blob lands in book_content
	// for fast reader open without a rebuild.
	const tokenizerVersion = tokenizerVersionOf(book.tokenizerVersion);
	const wi = WordIndex.build(content, tokenizerVersion);
	const { chapters, linkRanges } = importedWordColumns(wi, importChapters, importLinks);
	// Null means "imported before images were captured" and triggers a one-time
	// upgrade on open; an EPUB without images must therefore store `[]`.
	const imageAnchorsJson = importImageAnchors
		? JSON.stringify(toDbAnchors(wi, importImageAnchors))
		: null;

	// A page book has no words: its count is its pages, set by the importer.
	const wordCount = book.positionUnit === "page" ? (book.wordCount ?? 0) : wi.wordCount;
	await commitBookContent({ ...book, wordCount, tokenizerVersion }, content, {
		coverImage: coverImage ?? null,
		chapters,
		linkRanges,
		imageAnchors: imageAnchorsJson,
		wordIndexJson: wordIndexJsonFor(book, wi),
		markup: markupJson ?? null,
		importReport: importReportJson ?? null,
	});

	return book.id;
}

/**
 * Pull-sync insert path. Server delivers chapters already in DB shape
 * ({title, startWord}); preserve the server's wordCount when available so
 * chapter offsets stay coherent across devices.
 */
export async function addServerBookWithContent(
	book: NewBook,
	content: string,
	coverImage?: string | null,
	chaptersJson?: string | null,
	linkRangesJson?: string | null,
	markupJson?: string | null,
): Promise<string> {
	const wi = WordIndex.build(content, tokenizerVersionOf(book.tokenizerVersion));
	const wordCount = book.wordCount && book.wordCount > 0 ? book.wordCount : wi.wordCount;
	await commitBookContent({ ...book, wordCount }, content, {
		coverImage: coverImage ?? null,
		chapters: chaptersJson ?? null,
		linkRanges: linkRangesJson ?? null,
		imageAnchors: null,
		wordIndexJson: wordIndexJsonFor(book, wi),
		markup: markupJson ?? null,
	});
	return book.id;
}

/**
 * Backup-restore insert: chapters, links and image anchors go in as the backup
 * holds them, so word positions stay what they were. The word index is built
 * here from the text: a backup's own copy is not trusted to match it.
 */
export async function addRestoredBookWithContent(
	book: NewBook,
	content: string,
	cols: Omit<BookContentColumns, "wordIndexJson">,
): Promise<void> {
	const wi = WordIndex.build(content, tokenizerVersionOf(book.tokenizerVersion));
	const wordCount = book.positionUnit === "page" ? (book.wordCount ?? 0) : wi.wordCount;
	await commitBookContent({ ...book, wordCount }, content, {
		...cols,
		wordIndexJson: wordIndexJsonFor(book, wi),
	});
}

/** Mirrors core `hasRealProgress`. */
export function hasRealProgressSql(): SQL {
	return sql`(${books.firstSittingAt} IS NOT NULL AND ${books.wordPosition} > 0)`;
}

/** Core `isFinished` in SQL. */
export function isFinishedSql(): SQL {
	return isNotNull(books.finishedAt);
}

/**
 * Partial update any book metadata fields by id.
 * Accepts any subset of Book columns (except id).
 *
 * Every call stamps `updated_at` with `occurredAt`, which is what makes an edit
 * visible to sync's last-write-wins. Pass `{ isDeviceLocal: true }` for a write
 * that must not claim a newer revision: one touching only device-local columns
 * (`isActive`, `filePath`), or one replaying a fact the server already holds
 * (the `finishedAt` catch-up in the sync pull). Either would otherwise win a
 * merge against a real edit made elsewhere.
 *
 * Examples:
 *   updateBook("a1b2c3d4", { filePath: "…" }, Date.now(), { isDeviceLocal: true })
 *   updateBook("a1b2c3d4", { title: "Morning Star" })
 *   updateBook("a1b2c3d4", { wordPosition: wordPos(1234), lastRead: Date.now() })
 */
export async function updateBook(
	id: string,
	data: Partial<Omit<NewBook, "id">>,
	/** When the change happened. Defaults to now, but the sync pull
	 *  replays changes made on another device at another time, and stamping
	 *  those with wall clock would date an old finish to today. */
	occurredAt: number = serverNow(),
	options: { isDeviceLocal?: boolean; onlyIf?: SQL } = {},
): Promise<void> {
	const stamped: Partial<Omit<NewBook, "id">> = { ...data };
	// `updated_at` is the reading position's revision and nothing else: released
	// builds adopt the server's position whenever it is higher, so moving it for
	// a metadata edit would make them discard unpushed reading. Reader-editable
	// fields therefore carry their own stamp.
	const movesPosition = data.wordPosition !== undefined || data.lastRead !== undefined;
	const editsMetadata = METADATA_COLUMNS.some((column) => data[column] !== undefined);
	const editsSeries = SERIES_COLUMNS.some((column) => data[column] !== undefined);
	if (!options.isDeviceLocal && movesPosition && data.updatedAt === undefined) {
		stamped.updatedAt = occurredAt;
	}
	if (!options.isDeviceLocal && editsMetadata && data.metadataUpdatedAt === undefined) {
		stamped.metadataUpdatedAt = occurredAt;
	}
	if (!options.isDeviceLocal && editsSeries && data.seriesUpdatedAt === undefined) {
		stamped.seriesUpdatedAt = occurredAt;
	}
	if (
		!options.isDeviceLocal &&
		data.finishedAt !== undefined &&
		data.finishedUpdatedAt === undefined
	) {
		stamped.finishedUpdatedAt = occurredAt;
	}
	await db
		.update(books)
		.set(stamped)
		.where(options.onlyIf ? and(eq(books.id, id), options.onlyIf) : eq(books.id, id));
}

/**
 * Back to the first word. `finished_at` is kept, since only Mark as not finished
 * clears it, so a finished book goes to Automatic and stays Finished. Any other
 * book goes to Want to read: on Automatic a mere glance would put it back on
 * Reading. The next real sitting lifts Want to read
 * (`statusAfterRealSitting`). The revision lands above the row's own, so an
 * open reader adopts the start instead of saving its old word over it.
 */
export async function resetBookProgress(id: string): Promise<void> {
	const [row] = await db
		.select({ updatedAt: books.updatedAt, finishedAt: books.finishedAt })
		.from(books)
		.where(eq(books.id, id));
	if (!row) return;
	const now = serverNow();
	await updateBook(
		id,
		{
			wordPosition: wordPos(0),
			status: row.finishedAt == null ? "want" : null,
			updatedAt: Math.max(now, row.updatedAt + 1),
		},
		now,
	);
}

/**
 * Finishes a book at `at`, by reading to its end or by Mark as finished. A book
 * already finished keeps its first finish. A stored Want to read, Reading or
 * Dropped goes back to automatic, which now reads Finished. Returns whether it
 * finished the book.
 */
export async function markBookFinished(id: string, at: number = serverNow()): Promise<boolean> {
	const book = await getBook(id);
	if (!book) return false;
	const liftsStatus = book.status != null && book.status !== "finished";
	if (book.finishedAt != null) {
		if (liftsStatus) await updateBook(id, { status: null });
		return false;
	}
	await updateBook(id, {
		finishedAt: at,
		finishedUpdatedAt: nextFinishRevision(book),
		...(liftsStatus ? { status: null } : {}),
	});
	return true;
}

/** Mark as not finished: the book leaves Finished until it is finished again. */
export async function markBookNotFinished(id: string): Promise<void> {
	const book = await getBook(id);
	if (!book || (book.finishedAt == null && book.status !== "finished")) return;
	await updateBook(id, {
		finishedAt: null,
		finishedUpdatedAt: nextFinishRevision(book),
		...(book.status === "finished" ? { status: null } : {}),
	});
}

/** Above the row's own: at an equal revision sync keeps a stored finish, which would lose an undo. */
function nextFinishRevision(book: Book): number {
	return Math.max(serverNow(), book.finishedUpdatedAt + 1);
}

/**
 * Records a real sitting that started at `at`, keeping an earlier one. Claims
 * no revision: the marker merges earliest-wins on its own, and every push carries it.
 */
export async function markFirstSitting(id: string, at: number): Promise<void> {
	await db
		.update(books)
		.set({ firstSittingAt: at })
		.where(
			and(eq(books.id, id), or(isNull(books.firstSittingAt), sql`${books.firstSittingAt} > ${at}`)),
		);
}

export type PositionRow = { wordPosition: number; updatedAt: number };

/**
 * The reader's position write, as a register: it lands only while the row's
 * revision is still one the reader has seen (`baseRev`), so it can never replace
 * a newer position written meanwhile (a sync pull, a BLE device). Returns the revision it stamped, whether it landed, and the row as it is now.
 */
/**
 * A reader write's revision: `lastRead` on the server's clock, and above every
 * revision it has seen, even when this clock is behind.
 */
export function nextPositionRevision(lastRead: number, baseRev: number): number {
	return Math.max(lastRead + serverClockOffset(), baseRev + 1);
}

/**
 * A position a device reports, as a row update. `updatedAt` is the revision and
 * stays above the row's; `lastRead` is wall clock like every other writer's,
 * which the pending-position recovery compares against.
 */
export function devicePositionWrite(wordPosition: WordPosition, now: number, rowRevision: number) {
	return { wordPosition, lastRead: now, updatedAt: nextPositionRevision(now, rowRevision) };
}

export async function writeReaderPosition(
	id: string,
	write: {
		wordPosition: WordPosition;
		lastRead: number;
		baseRev: number;
		contentRev: number;
		/** The revision stamped when the reader was there, for a save written later. */
		stamp?: number;
	},
): Promise<{ isWritten: boolean; row: PositionRow | null; stamp: number }> {
	const stamp = Math.max(
		write.stamp ?? nextPositionRevision(write.lastRead, write.baseRev),
		write.baseRev + 1,
	);
	await updateBook(
		id,
		{ wordPosition: write.wordPosition, lastRead: write.lastRead, updatedAt: stamp },
		write.lastRead,
		{
			onlyIf: and(
				lte(books.updatedAt, write.baseRev),
				// A word of the text the writer read means another word in a later
				// revision, unless that revision kept the text.
				inArray(books.contentRev, revisionsWithSameText(id, write.contentRev)),
				// A page past the file that replaced the book's in its storage is no place in it.
				or(
					ne(books.positionUnit, "page"),
					eq(books.wordCount, 0),
					gt(books.wordCount, write.wordPosition),
				),
			),
		},
	);
	const [row] = await db
		.select({ wordPosition: books.wordPosition, updatedAt: books.updatedAt })
		.from(books)
		.where(eq(books.id, id));
	if (!row) return { isWritten: false, row: null, stamp };
	return {
		isWritten: row.updatedAt === stamp && row.wordPosition === write.wordPosition,
		row,
		stamp,
	};
}

/**
 * Writes a sync merge that was decided on rows read before the network fetch.
 * The reader may have saved since, so each part applies only while the row's
 * own stamp is still older than the server's: a position saved during the fetch
 * must not be replaced by the older one the server sent.
 *
 * Returns the columns no stamp guards (a bug), and the server's position when
 * the reader's own newer save made its guard skip it: the open reader still has
 * to decide whose position wins.
 */
export async function applyBookMerge(
	id: string,
	update: BookMergeUpdate,
	/** The server row's revision, the time the merged change was made. */
	occurredAt: number,
): Promise<{ unrouted: string[]; skippedPosition: PositionRow | null }> {
	const {
		addedAt,
		metadataUpdatedAt,
		wordPosition,
		updatedAt,
		lastRead,
		wordCount,
		title,
		author,
		description,
		language,
		status,
		rating,
		review,
		tags,
		hideFromProfile,
		seriesUpdatedAt,
		seriesName,
		seriesIndex,
		seriesVolume,
		positionUnit,
		sourceSha256,
		sourceReplaced,
		originalFormat,
		pageOptions,
		pageOptionsUpdatedAt,
		customCover,
		customCoverUpdatedAt,
		sourceConnectorId,
		sourcePath,
		placeUpdatedAt,
		...unrouted
	} = update;
	// A column added to BookMergeUpdate must be routed above, under its stamp.
	const exhaustive: Record<string, never> = unrouted;
	const skipped = Object.keys(exhaustive);
	if (skipped.length > 0 && import.meta.env.DEV) {
		throw new Error(`applyBookMerge: no stamp guards ${skipped.join(", ")}`);
	}
	// First: the finished stamp the position write sets depends on the unit.
	await applyPageBookMerge(id, {
		positionUnit,
		sourceSha256,
		originalFormat,
		pageOptions,
		pageOptionsUpdatedAt,
		customCover,
		customCoverUpdatedAt,
		sourceConnectorId,
		sourcePath,
		placeUpdatedAt,
	});
	let skippedPosition: PositionRow | null = null;
	if (wordPosition !== undefined && updatedAt !== undefined) {
		await updateBook(
			id,
			{
				wordPosition,
				updatedAt,
				...(lastRead !== undefined && { lastRead }),
				...(wordCount !== undefined && { wordCount }),
			},
			occurredAt,
			{ onlyIf: lt(books.updatedAt, updatedAt) },
		);
		const [now] = await db
			.select({ updatedAt: books.updatedAt })
			.from(books)
			.where(eq(books.id, id));
		if (now && now.updatedAt !== updatedAt) skippedPosition = { wordPosition, updatedAt };
	}
	if (sourceReplaced && wordCount !== undefined) {
		// `occurredAt` is the revision the count came with: a save or an adopt made since keeps its own.
		await db
			.update(books)
			.set({ wordCount, sourceReplaced, ...(sourceSha256 === null && { sourceSha256 }) })
			.where(
				and(eq(books.id, id), eq(books.positionUnit, "page"), eq(books.updatedAt, occurredAt)),
			);
	}
	// A missing count is filled whatever the position stamps decided.
	if (wordCount !== undefined) await setMissingWordCount(id, wordCount);
	if (metadataUpdatedAt !== undefined) {
		const metadata = Object.fromEntries(
			Object.entries({
				title,
				author,
				description,
				language,
				status,
				rating,
				review,
				tags,
				hideFromProfile,
			}).filter(([, value]) => value !== undefined),
		);
		await updateBook(id, { ...metadata, metadataUpdatedAt }, occurredAt, {
			onlyIf: lt(books.metadataUpdatedAt, metadataUpdatedAt),
		});
	}
	if (seriesUpdatedAt !== undefined) {
		await updateBook(
			id,
			{
				seriesName: seriesName ?? null,
				seriesIndex: seriesIndex ?? null,
				...(seriesVolume !== undefined && { seriesVolume }),
				seriesUpdatedAt,
			},
			occurredAt,
			{ onlyIf: lt(books.seriesUpdatedAt, seriesUpdatedAt) },
		);
	}
	if (addedAt !== undefined) {
		await updateBook(id, { addedAt }, occurredAt, { onlyIf: gt(books.addedAt, addedAt) });
	}
	return { unrouted: skipped, skippedPosition };
}

/**
 * A book found by its contents takes the storage place it was found at, unless
 * it has one or was ever moved: a file left behind by a move out is no new place.
 */
export async function adoptBookSource(
	id: string,
	sourceConnectorId: string,
	sourcePath: string,
): Promise<void> {
	await updateBook(id, { sourceConnectorId, sourcePath }, undefined, {
		isDeviceLocal: true,
		onlyIf: and(isNull(books.sourceConnectorId), eq(books.placeUpdatedAt, 0)),
	});
}

/** Each guarded in SQL by the rule `pageBookMergeUpdate` decided it on. */
async function applyPageBookMerge(
	id: string,
	update: Pick<
		BookMergeUpdate,
		| "positionUnit"
		| "sourceSha256"
		| "originalFormat"
		| "pageOptions"
		| "pageOptionsUpdatedAt"
		| "customCover"
		| "customCoverUpdatedAt"
		| "sourceConnectorId"
		| "sourcePath"
		| "placeUpdatedAt"
	>,
): Promise<void> {
	const local = { isDeviceLocal: true };
	if (update.placeUpdatedAt !== undefined) {
		await updateBook(
			id,
			{
				sourceConnectorId: update.sourceConnectorId ?? null,
				sourcePath: update.sourcePath ?? null,
				placeUpdatedAt: update.placeUpdatedAt,
			},
			undefined,
			{
				...local,
				onlyIf: and(eq(books.isCopy, false), lt(books.placeUpdatedAt, update.placeUpdatedAt)),
			},
		);
	} else if (update.sourceConnectorId && update.sourcePath) {
		await updateBook(
			id,
			{ sourceConnectorId: update.sourceConnectorId, sourcePath: update.sourcePath },
			undefined,
			{
				...local,
				onlyIf: and(isNull(books.sourceConnectorId), eq(books.placeUpdatedAt, 0)),
			},
		);
	}
	if (update.positionUnit === "page") {
		await updateBook(id, { positionUnit: "page" }, undefined, {
			...local,
			onlyIf: and(eq(books.positionUnit, "word"), eq(books.size, 0)),
		});
	}
	if (update.sourceSha256) {
		await updateBook(id, { sourceSha256: update.sourceSha256 }, undefined, {
			...local,
			onlyIf: and(isNull(books.sourceSha256), eq(books.sourceReplaced, false)),
		});
	}
	if (update.originalFormat) {
		await updateBook(id, { originalFormat: update.originalFormat }, undefined, {
			...local,
			onlyIf: isNull(books.originalFormat),
		});
	}
	if (update.pageOptionsUpdatedAt !== undefined) {
		await updateBook(
			id,
			{
				pageOptions: update.pageOptions ?? null,
				pageOptionsUpdatedAt: update.pageOptionsUpdatedAt,
			},
			undefined,
			{ ...local, onlyIf: lt(books.pageOptionsUpdatedAt, update.pageOptionsUpdatedAt) },
		);
	}
	if (update.customCoverUpdatedAt !== undefined) {
		await takeServerCustomCover(id, update.customCover ?? null, update.customCoverUpdatedAt);
	}
}

type BookStamps = {
	updatedAt: number;
	metadataUpdatedAt?: number | null;
	seriesUpdatedAt?: number | null;
};

/**
 * Lowers a book's stamps to what the server stored for them (see
 * `adoptPushStamps`). Only ever lowers, so adopting is never a new revision, and
 * only while the row still holds the pushed stamp.
 */
export async function adoptBookStamps(
	id: string,
	pushed: BookStamps,
	stored: { updatedAt: number; metadataUpdatedAt: number; seriesUpdatedAt?: number },
): Promise<void> {
	if (stored.updatedAt < pushed.updatedAt) {
		await db
			.update(books)
			.set({ updatedAt: stored.updatedAt })
			.where(and(eq(books.id, id), eq(books.updatedAt, pushed.updatedAt)));
	}
	if (pushed.metadataUpdatedAt != null && stored.metadataUpdatedAt < pushed.metadataUpdatedAt) {
		await db
			.update(books)
			.set({ metadataUpdatedAt: stored.metadataUpdatedAt })
			.where(and(eq(books.id, id), eq(books.metadataUpdatedAt, pushed.metadataUpdatedAt)));
	}
	if (
		pushed.seriesUpdatedAt != null &&
		stored.seriesUpdatedAt !== undefined &&
		stored.seriesUpdatedAt < pushed.seriesUpdatedAt
	) {
		await db
			.update(books)
			.set({ seriesUpdatedAt: stored.seriesUpdatedAt })
			.where(and(eq(books.id, id), eq(books.seriesUpdatedAt, pushed.seriesUpdatedAt)));
	}
}

export type ShiftedBookStamps = {
	id: string;
	before: { updatedAt: number; metadataUpdatedAt: number; seriesUpdatedAt: number };
	after: { updatedAt: number; metadataUpdatedAt: number; seriesUpdatedAt: number };
};

/**
 * Moves every book's revisions by `offsetMs`, never below 0, for stamps made
 * on a clock whose distance to the server's was not known yet. A series
 * revision of 0 means none and stays.
 */
export async function shiftBookStamps(offsetMs: number): Promise<ShiftedBookStamps[]> {
	const shift = (stamp: number) => Math.max(stamp + offsetMs, 0);
	const rows = await db
		.select({
			id: books.id,
			updatedAt: books.updatedAt,
			metadataUpdatedAt: books.metadataUpdatedAt,
			seriesUpdatedAt: books.seriesUpdatedAt,
		})
		.from(books);
	await db.update(books).set({
		updatedAt: sql`max(${books.updatedAt} + ${offsetMs}, 0)`,
		metadataUpdatedAt: sql`max(${books.metadataUpdatedAt} + ${offsetMs}, 0)`,
		seriesUpdatedAt: sql`CASE WHEN ${books.seriesUpdatedAt} > 0 THEN max(${books.seriesUpdatedAt} + ${offsetMs}, 0) ELSE ${books.seriesUpdatedAt} END`,
	});
	return rows.map(({ id, ...before }) => ({
		id,
		before,
		after: {
			updatedAt: shift(before.updatedAt),
			metadataUpdatedAt: shift(before.metadataUpdatedAt),
			seriesUpdatedAt: before.seriesUpdatedAt > 0 ? shift(before.seriesUpdatedAt) : 0,
		},
	}));
}

/** Nothing was read in this app before it existed, so a session stamped earlier
 *  than this is a device clock that had not synced yet, not history. */
const EARLIEST_PLAUSIBLE_SESSION = Date.UTC(2025, 0, 1);

/**
 * Pull back an add date that post-dates the book's own reading history.
 *
 * A library restored from the server arrives with the pushing device's row
 * revision in `added_at`, which sits at or after the last time each book was
 * read. Reading sessions do sync and carry true timestamps, so the earliest one
 * is a sound lower bound: a book cannot have been read before it was added.
 *
 * Sessions below `EARLIEST_PLAUSIBLE_SESSION` are ignored. A device that starts
 * reading before its clock has synced stamps a sitting somewhere near the epoch,
 * and that date would otherwise ratchet the book (and, once pushed, every other
 * device) down to 1970 with no way back: the merge only ever moves the date
 * earlier.
 *
 * Idempotent: the bound is a minimum, so re-running never moves a row twice.
 */
export async function backfillAddedAt(): Promise<void> {
	const firstSession = sql`(SELECT MIN(${readingSessions.startedAt}) FROM ${readingSessions}
		WHERE ${readingSessions.bookId} = ${books.id}
			AND ${readingSessions.startedAt} >= ${EARLIEST_PLAUSIBLE_SESSION})`;
	await db
		.update(books)
		.set({ addedAt: firstSession })
		.where(sql`${firstSession} IS NOT NULL AND ${firstSession} < ${books.addedAt}`);
}

/**
 * Only fills a 0, so a count that arrived meanwhile (import, sync) is never
 * overwritten. Leaves `updated_at` alone: that stamp is the position's revision,
 * and every push already carries the count.
 */
export async function setMissingWordCount(id: string, wordCount: number): Promise<void> {
	if (wordCount <= 0) return;
	await db
		.update(books)
		.set({ wordCount })
		.where(and(eq(books.id, id), eq(books.wordCount, 0), eq(books.positionUnit, "word")));
}

/**
 * Count the words of books imported before v1.4.0, whose migration added
 * `word_count` as 0 and whose fill was removed before release. Rows without a
 * content row (serial chapters not fetched yet) are skipped.
 *
 * @returns how many books got a count.
 */
export async function backfillWordCounts(): Promise<number> {
	const rows = await db
		.select({ id: books.id })
		.from(books)
		.innerJoin(bookContent, eq(bookContent.bookId, books.id))
		.where(and(eq(books.wordCount, 0), eq(books.deleted, false)));
	let healed = 0;
	// One book at a time: each rebuild holds a whole book in memory.
	for (const { id } of rows) {
		try {
			const wordIndex = await loadBookWordIndex(id);
			if (!wordIndex || wordIndex.wordCount <= 0) continue;
			await setMissingWordCount(id, wordIndex.wordCount);
			healed++;
		} catch (err) {
			// One unreadable book must not keep every later one at 0 on each start.
			log.warn("db", `word count backfill skipped ${id}:`, err);
		}
	}
	return healed;
}

/** Live books other than `exceptId` whose original is the stored file at `filePath`. */
export async function countLiveBooksUsingFile(
	filePath: string,
	exceptId: string | null,
): Promise<number> {
	const rows = await db
		.select({ id: books.id })
		.from(books)
		.where(
			and(
				eq(books.filePath, filePath),
				eq(books.deleted, false),
				exceptId === null ? undefined : ne(books.id, exceptId),
			),
		);
	return rows.length;
}

export async function getLiveOriginalPaths(): Promise<string[]> {
	const rows = await db
		.selectDistinct({ filePath: books.filePath })
		.from(books)
		.where(and(isNotNull(books.filePath), eq(books.deleted, false)));
	return rows.flatMap((r) => (r.filePath ? [r.filePath] : []));
}

/** Rows still pointing at a pre-3.0 `books/<id>.<ext>` original, tombstones included. */
export async function getLegacyOriginalRows(): Promise<
	{ id: string; filePath: string; deleted: boolean }[]
> {
	const rows = await db
		.select({ id: books.id, filePath: books.filePath, deleted: books.deleted })
		.from(books)
		.where(like(books.filePath, "books/%"))
		.orderBy(asc(books.id));
	return rows.flatMap((r) => (r.filePath ? [{ ...r, filePath: r.filePath }] : []));
}

/** Live rows naming a stored original but no fingerprint, in id order. */
export async function getUnhashedOriginalRows(): Promise<{ id: string; filePath: string }[]> {
	const rows = await db
		.select({ id: books.id, filePath: books.filePath })
		.from(books)
		.where(
			and(
				like(books.filePath, "originals/%"),
				isNull(books.originalSha256),
				eq(books.deleted, false),
			),
		)
		.orderBy(asc(books.id));
	return rows.flatMap((r) => (r.filePath ? [{ id: r.id, filePath: r.filePath }] : []));
}

/** Stored EPUB originals whose series was never set or cleared, in id order after `afterId`. */
export async function getSeriesBackfillCandidates(
	afterId: string | null,
	limit: number,
): Promise<{ id: string; filePath: string }[]> {
	const rows = await db
		.select({ id: books.id, filePath: books.filePath })
		.from(books)
		.where(
			and(
				eq(books.fileFormat, "epub"),
				isNotNull(books.filePath),
				isNull(books.seriesName),
				isNull(books.seriesIndex),
				eq(books.seriesUpdatedAt, 0),
				eq(books.deleted, false),
				afterId === null ? undefined : gt(books.id, afterId),
			),
		)
		.orderBy(asc(books.id))
		.limit(limit);
	return rows.flatMap((r) => (r.filePath ? [{ id: r.id, filePath: r.filePath }] : []));
}

/** Revision 1 beats a series no device ever set and loses to any a user set or
 *  cleared, on this device or another one this device has not pulled yet. */
const SERIES_FROM_FILE_REVISION = 1;

/** Sets the series only while the book still has none and no revision. */
export async function fillEmptyBookSeries(id: string, series: OpfSeries): Promise<void> {
	await updateBook(id, { ...series, seriesUpdatedAt: SERIES_FROM_FILE_REVISION }, undefined, {
		onlyIf: and(isNull(books.seriesName), isNull(books.seriesIndex), eq(books.seriesUpdatedAt, 0)),
	});
}

/**
 * Mark one book as active and clear isActive on every other book.
 * Also resets position to 0 for the newly activated book.
 *
 * Two targeted UPDATE statements - no full table scan, no race window from
 * a fetch-then-fan-out pattern.
 *
 * `is_active` is device-local (which book sits on this ESP32) and never syncs,
 * so neither statement touches `updated_at`.
 */
export async function setActiveBook(id: string): Promise<void> {
	// Deactivate all others in one statement
	await db.update(books).set({ isActive: false }).where(ne(books.id, id));
	// Activate the target - preserve its current position (may have been read in-app)
	await db.update(books).set({ isActive: true }).where(eq(books.id, id));
}

/**
 * Soft-delete a book: drop content + highlights, keep the metadata row as a tombstone.
 *
 * The tombstone is pushed to the server on next sync, where it's promoted to a sticky
 * `deleted=true` row that prevents resurrection from any other device. After other
 * devices pull the tombstone, they hard-delete locally via `hardDeleteBook()`.
 *
 * NOTE: This only handles DB cleanup. To also delete the file from disk,
 * use the `removeBook()` function from the bookImport service instead.
 */
export async function deleteBook(id: string, mergedInto: string | null = null): Promise<void> {
	// The tombstone goes first, and the order matters because these four
	// statements are not one transaction. Cascading first and dying before the
	// tombstone would leave a book that still looks alive locally while its
	// highlights and glossary are gone — and the next push, being a full
	// snapshot, would then tombstone those rows on the server and every other
	// device. Tombstoning first makes a half-finished delete leave orphan child
	// rows instead, which are harmless: the push suppresses a tombstoned book's
	// content, and a later retry cleans them up.
	await db
		.update(books)
		.set({ deleted: true, isActive: false, mergedInto, updatedAt: serverNow() })
		.where(eq(books.id, id));
	await rememberDroppedSource(id);
	clearPendingPosition(id);
	if (mergedInto) await handOverEntryLinks(id, mergedInto);
	else await reviveEntriesOfBook(id);
	await deleteSeriesEmptiedByBook(id);
	// Cascade book-scoped glossary entries; global ones (bookId IS NULL) survive
	await db.delete(glossaryEntries).where(eq(glossaryEntries.bookId, id));
	await db.delete(highlights).where(eq(highlights.bookId, id));
	await db.delete(bookContent).where(eq(bookContent.bookId, id));
	touchBookText(id);
	await db.delete(bookImages).where(eq(bookImages.bookId, id));
	await db.delete(bookCustomCovers).where(eq(bookCustomCovers.bookId, id));
	await db.delete(bookBlobs).where(eq(bookBlobs.bookId, id));
	await db.delete(deviceBookRevisions).where(eq(deviceBookRevisions.bookId, id));
	await db.delete(ownPositionRevisions).where(eq(ownPositionRevisions.bookId, id));
	await db.delete(bookPageMaps).where(eq(bookPageMaps.bookId, id));
	await db.delete(pageMarks).where(eq(pageMarks.bookId, id));
	await handOverOriginalUpload(id, mergedInto);
	// Tombstoned rather than deleted so the removal reaches the server.
	await db
		.update(readingGoals)
		.set({ deleted: true, updatedAt: Date.now() })
		.where(and(eq(readingGoals.bookId, id), eq(readingGoals.deleted, false)));
	await db
		.update(bookmarks)
		.set({ deleted: true, updatedAt: serverNow() })
		.where(and(eq(bookmarks.bookId, id), eq(bookmarks.deleted, false)));
}

/**
 * Deletes content and image rows no book points to, left behind by a page that
 * closed mid-import (see `commitBookContent`). Run at start, before anything
 * can be importing. Returns how many content rows went.
 */
export async function deleteOrphanedContentRows(): Promise<number> {
	const noBook = (bookId: SQLWrapper) => sql`${bookId} NOT IN (SELECT ${books.id} FROM ${books})`;
	const orphans = await db
		.select({ bookId: bookContent.bookId })
		.from(bookContent)
		.where(noBook(bookContent.bookId));
	if (orphans.length > 0) {
		await db.delete(bookContent).where(noBook(bookContent.bookId));
		touchBookText(...orphans.map((o) => o.bookId));
	}
	// Each write rewrites the whole legacy web store, so a clean start must write nothing.
	const orphanImage = await db
		.select({ bookId: bookImages.bookId })
		.from(bookImages)
		.where(noBook(bookImages.bookId))
		.limit(1);
	if (orphanImage.length > 0) await db.delete(bookImages).where(noBook(bookImages.bookId));
	const orphanCover = await db
		.select({ bookId: bookCustomCovers.bookId })
		.from(bookCustomCovers)
		.where(noBook(bookCustomCovers.bookId))
		.limit(1);
	if (orphanCover.length > 0) {
		await db.delete(bookCustomCovers).where(noBook(bookCustomCovers.bookId));
	}
	const noLiveBook = (bookId: SQLWrapper) =>
		sql`${bookId} NOT IN (SELECT ${books.id} FROM ${books} WHERE ${books.deleted} = 0)`;
	const orphanBlob = await db
		.select({ bookId: bookBlobs.bookId })
		.from(bookBlobs)
		.where(noLiveBook(bookBlobs.bookId))
		.limit(1);
	if (orphanBlob.length > 0) await db.delete(bookBlobs).where(noLiveBook(bookBlobs.bookId));
	return orphans.length;
}

/**
 * Hard-delete the book row plus its content and highlights.
 * Used by sync pull when the server reports a tombstone — runs on devices that
 * didn't originate the delete and therefore still have the local rows.
 */
export async function hardDeleteBook(id: string): Promise<void> {
	await rememberDroppedSource(id);
	await db.delete(glossaryEntries).where(eq(glossaryEntries.bookId, id));
	await db.delete(highlights).where(eq(highlights.bookId, id));
	await db.delete(bookContent).where(eq(bookContent.bookId, id));
	await db.delete(bookImages).where(eq(bookImages.bookId, id));
	await db.delete(bookCustomCovers).where(eq(bookCustomCovers.bookId, id));
	await db.delete(bookBlobs).where(eq(bookBlobs.bookId, id));
	await db.delete(readingGoals).where(eq(readingGoals.bookId, id));
	await db.delete(bookmarks).where(eq(bookmarks.bookId, id));
	await db.delete(deviceBookRevisions).where(eq(deviceBookRevisions.bookId, id));
	await db.delete(ownPositionRevisions).where(eq(ownPositionRevisions.bookId, id));
	await db.delete(bookPageMaps).where(eq(bookPageMaps.bookId, id));
	await db.delete(pageMarks).where(eq(pageMarks.bookId, id));
	await db.delete(originalUploads).where(eq(originalUploads.bookId, id));
	await db.delete(books).where(eq(books.id, id));
	touchBookText(id);
	clearPendingPosition(id);
}
