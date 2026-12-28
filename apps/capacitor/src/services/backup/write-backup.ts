import { TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import journal from "../../../drizzle/meta/_journal.json";
import { log } from "../../utils/log";
import { type BlobBackend, blobBackend, bookImageBytes } from "../blobs";
import { commitRemovals } from "../db/hooks/undoable-removal";
import { queries } from "../db/queries";
import { getBookContent, getBookImages, getBookWordIndexJson } from "../db/queries/books";
import { getLivePageMarks } from "../db/queries/page-marks";
import type { Book, Settings } from "../db/schema";
import { sha256OfRanges } from "../originals";
import { type ByteSource, sha256OfBytes } from "../originals/paths";
import { bookmarkToSync } from "../sync/bookmark-sync";
import {
	collectionBookToSync,
	collectionEntryToSync,
	collectionToSync,
} from "../sync/collection-sync";
import { connectorToSync } from "../sync/connector-sync";
import { customThemeToSync } from "../sync/custom-theme-sync";
import {
	bookToSync,
	entryToSync,
	goalToSync,
	highlightToSync,
	seriesToSync,
	sessionToSync,
	settingsToSync,
} from "../sync/index";
import { pageMarkToSync } from "../sync/page-mark-sync";
import { openStreamHasher } from "../sync/part-hash";
import { savedMixToSync } from "../sync/saved-mix-sync";
import { smartShelfToSync } from "../sync/smart-shelf-sync";
import { speedTestToSync } from "../sync/speed-test-sync";
import { wishlistItemToSync } from "../sync/wishlist-sync";
import type { BackupArchive } from "./archive-client";
import { MAX_BACKUP_BYTES, originalCap, ownBuffer } from "./limits";
import { pageLabeller } from "./page-labels";

export const BACKUP_FORMAT = "lesefluss-backup";
/**
 * 2 added markup and the content-addressed `blobs/` and `originals/` (LESE-85.12);
 * 3 added collection entries, which an app reading 2 would drop unseen.
 */
export const BACKUP_VERSION = 3;

/** Kept free under MAX_BACKUP_BYTES for the rows and the manifest written after the originals. */
const BACKUP_TAIL_BYTES = 64 * 1024 * 1024;

export type BackupProgress = {
	book: number;
	books: number;
	bytes: number;
	/** How much of the original being written now is in, 0 to 1. */
	fileShare?: number;
};

export type BackupManifest = {
	format: typeof BACKUP_FORMAT;
	version: number;
	appVersion: string;
	/** The last local migration, so a restore knows which column set the rows carry. */
	schemaTag: string;
	exportedAt: number;
	counts: Record<string, number>;
	/** The sha256 of every file under `blobs/`, each written once however many books hold it. */
	blobs?: string[];
	/** Books whose file is not in the backup though they have or need one: on this device it was unreadable, or a page book's file is elsewhere. */
	leftOut?: LeftOutBook[];
};

/** Why a book's file is not in the backup; absent in a manifest from before LESE-372. */
export type LeftOutReason = "streamed" | "not_here" | "too_large" | "unreadable";
export type LeftOutBook = { bookId: string; title: string; reason?: LeftOutReason };

export type WriteBackupOptions = {
	appVersion: string;
	now: Date;
	signal?: AbortSignal;
	onProgress?: (progress: BackupProgress) => void;
	/** Opens a book's original file for range reads; left out where originals are not kept. */
	openOriginal?: (filePath: string) => Promise<ByteSource>;
};

export const IMAGE_EXT: Record<string, string> = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/svg+xml": "svg",
	"image/avif": "avif",
	"image/bmp": "bmp",
};

const TEXT_FORMATS = new Set(["txt", "html", "md"]);

const isLive = (row: { deleted?: boolean }) => !row.deleted;

const json = (value: unknown) => ({ kind: "json", value }) as const;

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * `synced` is what sync carries between devices, and all a restore applies;
 * `localOnly` (onboarding, dev mode, BLE, the per-device sync opt-outs) is kept
 * for reference only.
 */
export function settingsForBackup(settings: Settings) {
	const synced = settingsToSync(settings);
	const syncedKeys = new Set<string>(Object.keys(synced));
	const localOnly = Object.fromEntries(
		Object.entries(settings).filter(([key]) => key !== "id" && !syncedKeys.has(key)),
	);
	return { synced, localOnly };
}

/**
 * The account's whole library into `archive`: every live row in its sync shape under
 * `data/`, and per book its content columns verbatim, its body images and its
 * original file under `books/<id>/`. Tombstones and paired devices stay out.
 */
export async function writeBackup(
	archive: BackupArchive,
	options: WriteBackupOptions,
): Promise<BackupManifest> {
	const { signal, onProgress, openOriginal } = options;
	await commitRemovals();
	const [
		books,
		settings,
		series,
		highlights,
		glossary,
		sessions,
		goals,
		bookmarks,
		collections,
		collectionBooks,
		smartShelves,
		wishlist,
		speedTests,
		collectionEntries,
		connectors,
		pageMarks,
		customThemes,
		savedMixes,
	] = await Promise.all([
		queries.getAllBooks(),
		queries.getSettings(),
		queries.getSeriesForSync(),
		queries.getAllHighlights(),
		queries.getAllEntries(),
		queries.getAllReadingSessions(),
		queries.getAllGoalsForSync(),
		queries.getAllBookmarksForSync(),
		queries.getAllCollectionsForSync(),
		queries.getAllCollectionBooksForSync(),
		queries.getAllSmartShelvesForSync(),
		queries.getAllWishlistForSync(),
		queries.getSpeedTests(),
		queries.getAllCollectionEntriesForSync(),
		queries.getAllConnectorsForSync(),
		getLivePageMarks(),
		queries.getAllCustomThemesForSync(),
		queries.getAllSavedMixesForSync(),
	]);
	signal?.throwIfAborted();
	const pages = pageLabeller(books);

	const data: Record<string, unknown[] | object> = {
		series: series.map(seriesToSync).filter(isLive),
		highlights: highlights.map(highlightToSync),
		glossary: glossary.map(entryToSync),
		readingSessions: sessions.map((s) => pages.session(sessionToSync(s))),
		readingGoals: goals.map(goalToSync).filter(isLive),
		bookmarks: bookmarks
			.map(bookmarkToSync)
			.filter(isLive)
			.map((b) => pages.bookmark(b)),
		// A watched folder and a streamed book point at their connection: its row (never a key) comes along.
		connectors: connectors.map(connectorToSync).filter(isLive),
		collections: collections.map((c) => collectionToSync(c, { withFolder: true })).filter(isLive),
		collectionBooks: collectionBooks.map(collectionBookToSync).filter(isLive),
		collectionEntries: collectionEntries.map(collectionEntryToSync).filter(isLive),
		smartShelves: smartShelves.map(smartShelfToSync).filter(isLive),
		wishlist: wishlist.map(wishlistItemToSync).filter(isLive),
		speedTests: speedTests.map(speedTestToSync),
		pageMarks: pageMarks.flatMap((row) => pageMarkToSync(row) ?? []),
		customThemes: customThemes.map(customThemeToSync).filter(isLive),
		savedMixes: savedMixes.map(savedMixToSync).filter(isLive),
		settings: settingsForBackup(settings),
	};
	const counts: Record<string, number> = {};
	for (const [name, rows] of Object.entries(data)) {
		await archive.add(`data/${name}.json`, json(rows), true);
		if (Array.isArray(rows)) counts[name] = rows.length;
	}

	counts.bookContents = 0;
	counts.images = 0;
	counts.originals = 0;
	const written: Written = {
		blobs: new Set(),
		originals: new Set(),
		brokenOriginals: new Set(),
		store: blobBackend(),
	};
	const report = (book: number, fileShare?: number) =>
		onProgress?.({ book, books: books.length, bytes: archive.bytesWritten, fileShare });
	report(0);
	const kept = new Map<string, { content: boolean; images: number }>();
	for (const book of books) {
		await yieldToUi();
		signal?.throwIfAborted();
		const wrote = await writeBook(archive, book, written);
		counts.bookContents += wrote.content ? 1 : 0;
		counts.images += wrote.images;
		// A standalone book without its text was deleted while the backup ran.
		if (wrote.content || book.seriesId) kept.set(book.id, wrote);
	}
	// Originals go last, so the size budget they check already holds every book's text and images.
	const bookRows: unknown[] = [];
	const leftOut: LeftOutBook[] = [];
	for (const [i, book] of books.entries()) {
		const wrote = kept.get(book.id);
		if (!wrote) {
			report(i + 1);
			continue;
		}
		await yieldToUi();
		signal?.throwIfAborted();
		// The text above already holds a text book whole; a lost original only costs a re-parse.
		const fileResult =
			wrote.content && openOriginal && book.filePath
				? await writeBookOriginal(archive, book, book.filePath, openOriginal, written, {
						signal,
						onShare: (share) => report(i, share),
					})
				: ({
						leftOut: book.sourceConnectorId && !book.filePath ? "streamed" : "not_here",
					} as const);
		const original = "sha256" in fileResult ? { sha256: fileResult.sha256 } : null;
		counts.originals += original ? 1 : 0;
		const customCover =
			book.customCoverUpdatedAt > 0 ? await queries.getBookCustomCover(book.id) : undefined;
		bookRows.push(
			pages.book(
				{
					...bookToSync(book, undefined, customCover),
					lastRead: book.lastRead,
					fileFormat: book.fileFormat,
					originKey: book.originKey,
					positionUnit: book.positionUnit,
					chapterError: book.chapterError,
					imageCount: wrote.images,
					original,
				},
				book,
			),
		);
		if ("leftOut" in fileResult && (book.filePath || book.positionUnit === "page")) {
			leftOut.push({ bookId: book.id, title: book.title, reason: fileResult.leftOut });
		}
		report(i + 1);
	}
	// Written after the books, so it lists only those whose text made it in.
	await archive.add("data/books.json", json(bookRows), true);
	counts.books = bookRows.length;

	const manifest: BackupManifest = {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		appVersion: options.appVersion,
		schemaTag: journal.entries.at(-1)?.tag ?? "unknown",
		exportedAt: options.now.getTime(),
		counts,
		blobs: [...written.blobs],
		leftOut,
	};
	await archive.add(
		"manifest.json",
		{ kind: "text", value: JSON.stringify(manifest, null, 2) },
		true,
	);
	return manifest;
}

type Written = {
	blobs: Set<string>;
	originals: Set<string>;
	/** Entries that ended early: a second entry by the same name would make the archive ambiguous. */
	brokenOriginals: Set<string>;
	store: BlobBackend | null;
};

const blobPath = (sha256: string, mime: string) => `blobs/${sha256}.${IMAGE_EXT[mime] ?? "bin"}`;

async function writeBook(
	archive: BackupArchive,
	book: Book,
	written: Written,
): Promise<{ content: boolean; images: number }> {
	const dir = `books/${book.id}`;
	const content = await getBookContent(book.id);
	const images = content ? await getBookImages(book.id) : [];
	const imageFiles: {
		key: string;
		sha256: string;
		mime: string;
		width: number;
		height: number;
		isLineArt: boolean;
	}[] = [];
	for (const image of images) {
		const bytes = await bookImageBytes(book.id, image.key, written.store);
		if (!bytes) continue;
		const sha256 = await sha256OfBytes(bytes);
		if (!written.blobs.has(sha256)) {
			await archive.add(blobPath(sha256, image.mime), {
				kind: "bytes",
				value: new Uint8Array(bytes),
			});
			written.blobs.add(sha256);
		}
		const { key, mime, width, height, isLineArt } = image;
		imageFiles.push({ key, sha256, mime, width, height, isLineArt });
	}
	if (content) {
		const record = {
			bookId: book.id,
			content: content.content,
			coverImage: content.coverImage,
			chapters: content.chapters,
			wordIndex: await getBookWordIndexJson(book.id),
			linkRanges: content.linkRanges,
			imageAnchors: content.imageAnchors,
			images: imageFiles,
		};
		await archive.add(`${dir}/content.json`, json(record), true);
		if (content.markup) {
			await archive.add(`${dir}/markup.json`, { kind: "text", value: content.markup }, true);
		}
	}

	return { content: !!content, images: imageFiles.length };
}

/** The book's original under `originals/<sha256>`, or null when it could not be read whole. */
async function writeBookOriginal(
	archive: BackupArchive,
	book: Book,
	filePath: string,
	openOriginal: NonNullable<WriteBackupOptions["openOriginal"]>,
	written: Written,
	{ signal, onShare }: { signal?: AbortSignal; onShare(share: number): void },
): Promise<{ sha256: string } | { leftOut: LeftOutReason }> {
	const failed = (err: unknown, reason: LeftOutReason = "unreadable") => {
		signal?.throwIfAborted();
		log.warn("backup", "an original was left out of the backup:", err);
		return { leftOut: reason };
	};
	let source: ByteSource;
	try {
		source = await openOriginal(filePath);
	} catch (err) {
		return failed(err, "not_here");
	}
	const format = book.fileFormat;
	// Past either a restore refuses the file, or the whole backup.
	if (
		source.size > originalCap(format) ||
		archive.bytesWritten + source.size > MAX_BACKUP_BYTES - BACKUP_TAIL_BYTES
	) {
		return failed(new Error("ORIGINAL_TOO_LARGE"), "too_large");
	}
	if (TEXT_FORMATS.has(format) && source.size <= TEXT_IMPORT_MAX_BYTES) {
		let bytes: Uint8Array;
		try {
			bytes = await source.read(0, source.size, signal);
		} catch (err) {
			return failed(err);
		}
		const sha256 = await sha256OfBytes(ownBuffer(bytes));
		if (!written.originals.has(sha256)) {
			await archive.add(`originals/${sha256}.${format}`, { kind: "bytes", value: bytes }, true);
			written.originals.add(sha256);
		}
		return { sha256 };
	}
	// The entry is named before its bytes go out: by the row's hash, or for a file
	// stored before it had one, by a first pass over it.
	let sha256 = book.originalSha256;
	if (!sha256) {
		try {
			sha256 = await sha256OfRanges(source.size, (offset, length) =>
				source.read(offset, length, signal),
			);
		} catch (err) {
			return failed(err);
		}
	}
	if (written.originals.has(sha256)) return { sha256 };
	if (written.brokenOriginals.has(sha256)) return { leftOut: "unreadable" };
	const hasher = await openStreamHasher();
	let matches: boolean;
	let hashFailed = false;
	let sent = 0;
	try {
		// A copy: the hasher takes its bytes over, and the archive sends the piece after it.
		// A hash that fails must not throw out of the entry, which would leave it unended.
		const complete = await archive.addFile(`originals/${sha256}.${format}`, source, (chunk) => {
			onShare(sent / source.size);
			sent += chunk.byteLength;
			return hasher.update(new Uint8Array(chunk)).catch(() => {
				hashFailed = true;
			});
		});
		matches = complete && !hashFailed && (await hasher.digest().catch(() => null)) === sha256;
	} finally {
		hasher.close();
	}
	// An entry that ended early or differs from its name stays unnamed by any book; a restore never reads it.
	if (!matches) {
		written.brokenOriginals.add(sha256);
		return failed(new Error("ORIGINAL_CHANGED"));
	}
	written.originals.add(sha256);
	return { sha256 };
}
