import journal from "../../../drizzle/meta/_journal.json";
import { bookImageDataUrl } from "../blobs";
import { queries } from "../db/queries";
import { getBookContent, getBookImages, getBookWordIndexJson } from "../db/queries/books";
import type { Book, Settings } from "../db/schema";
import { bookmarkToSync } from "../sync/bookmark-sync";
import { collectionBookToSync, collectionToSync } from "../sync/collection-sync";
import {
	bookToSync,
	entryToSync,
	goalToSync,
	highlightToSync,
	seriesToSync,
	sessionToSync,
	settingsToSync,
} from "../sync/index";
import { smartShelfToSync } from "../sync/smart-shelf-sync";
import { speedTestToSync } from "../sync/speed-test-sync";
import { wishlistItemToSync } from "../sync/wishlist-sync";
import type { BackupArchive } from "./archive-client";

export const BACKUP_FORMAT = "lesefluss-backup";
export const BACKUP_VERSION = 1;

export type BackupProgress = { book: number; books: number; bytes: number };

export type BackupManifest = {
	format: typeof BACKUP_FORMAT;
	version: typeof BACKUP_VERSION;
	appVersion: string;
	/** The last local migration, so a restore knows which column set the rows carry. */
	schemaTag: string;
	exportedAt: number;
	counts: Record<string, number>;
};

export type WriteBackupOptions = {
	appVersion: string;
	now: Date;
	signal?: AbortSignal;
	onProgress?: (progress: BackupProgress) => void;
	/** Reads a book's original file; left out where originals are not kept (the web). */
	readOriginal?: (filePath: string) => Promise<ArrayBuffer>;
};

const IMAGE_EXT: Record<string, string> = {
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
	const { signal, onProgress, readOriginal } = options;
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
	]);
	signal?.throwIfAborted();

	const data: Record<string, unknown[] | object> = {
		series: series.map(seriesToSync).filter(isLive),
		highlights: highlights.map(highlightToSync),
		glossary: glossary.map(entryToSync),
		readingSessions: sessions.map(sessionToSync),
		readingGoals: goals.map(goalToSync).filter(isLive),
		bookmarks: bookmarks.map(bookmarkToSync).filter(isLive),
		collections: collections.map(collectionToSync).filter(isLive),
		collectionBooks: collectionBooks.map(collectionBookToSync).filter(isLive),
		smartShelves: smartShelves.map(smartShelfToSync).filter(isLive),
		wishlist: wishlist.map(wishlistItemToSync).filter(isLive),
		speedTests: speedTests.map(speedTestToSync),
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
	const report = (book: number) =>
		onProgress?.({ book, books: books.length, bytes: archive.bytesWritten });
	report(0);
	const bookRows: unknown[] = [];
	for (const [i, book] of books.entries()) {
		await yieldToUi();
		signal?.throwIfAborted();
		const written = await writeBook(archive, book, readOriginal);
		counts.bookContents += written.content ? 1 : 0;
		counts.images += written.images;
		counts.originals += written.original ? 1 : 0;
		// A standalone book without its text was deleted while the backup ran.
		if (written.content || book.seriesId) {
			bookRows.push({
				...bookToSync(book),
				lastRead: book.lastRead,
				fileFormat: book.fileFormat,
				originKey: book.originKey,
				chapterError: book.chapterError,
			});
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
	};
	await archive.add(
		"manifest.json",
		{ kind: "text", value: JSON.stringify(manifest, null, 2) },
		true,
	);
	return manifest;
}

async function writeBook(
	archive: BackupArchive,
	book: Book,
	readOriginal: WriteBackupOptions["readOriginal"],
): Promise<{ content: boolean; images: number; original: boolean }> {
	const dir = `books/${book.id}`;
	const content = await getBookContent(book.id);
	const images = content ? await getBookImages(book.id) : [];
	const imageFiles: {
		key: string;
		file: string;
		mime: string;
		width: number;
		height: number;
		isLineArt: boolean;
	}[] = [];
	for (const [n, image] of images.entries()) {
		const dataUrl = await bookImageDataUrl(book.id, image.key);
		if (!dataUrl) continue;
		const file = `images/${n}.${IMAGE_EXT[image.mime] ?? "bin"}`;
		await archive.add(`${dir}/${file}`, { kind: "dataUrl", value: dataUrl });
		imageFiles.push({ ...image, file });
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
	}

	let original = false;
	if (readOriginal && book.filePath) {
		// The content above already holds the whole book; a lost original only costs a re-parse.
		const bytes = await readOriginal(book.filePath).catch(() => null);
		if (bytes) {
			const path = `${dir}/original.${book.fileFormat}`;
			await archive.add(
				path,
				{ kind: "bytes", value: new Uint8Array(bytes) },
				TEXT_FORMATS.has(book.fileFormat),
			);
			original = true;
		}
	}
	return { content: !!content, images: imageFiles.length, original };
}
