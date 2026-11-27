import journal from "../../../drizzle/meta/_journal.json";
import { type BlobBackend, blobBackend, bookImageBytes } from "../blobs";
import { queries } from "../db/queries";
import { getBookContent, getBookImages, getBookWordIndexJson } from "../db/queries/books";
import type { Book, Settings } from "../db/schema";
import { sha256OfBytes } from "../originals/paths";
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
import { pageLabeller } from "./page-labels";

export const BACKUP_FORMAT = "lesefluss-backup";
/** 2 added markup and the content-addressed `blobs/` and `originals/` (LESE-85.12). */
export const BACKUP_VERSION = 2;

export type BackupProgress = { book: number; books: number; bytes: number };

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
};

export type WriteBackupOptions = {
	appVersion: string;
	now: Date;
	signal?: AbortSignal;
	onProgress?: (progress: BackupProgress) => void;
	/** Reads a book's original file; left out where originals are not kept (the web). */
	readOriginal?: (filePath: string) => Promise<ArrayBuffer>;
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
	const written: Written = { blobs: new Set(), originals: new Set(), store: blobBackend() };
	const report = (book: number) =>
		onProgress?.({ book, books: books.length, bytes: archive.bytesWritten });
	report(0);
	const bookRows: unknown[] = [];
	for (const [i, book] of books.entries()) {
		await yieldToUi();
		signal?.throwIfAborted();
		const wrote = await writeBook(archive, book, readOriginal, written);
		counts.bookContents += wrote.content ? 1 : 0;
		counts.images += wrote.images;
		counts.originals += wrote.original ? 1 : 0;
		// A standalone book without its text was deleted while the backup ran.
		if (wrote.content || book.seriesId) {
			bookRows.push(
				pages.book(
					{
						...bookToSync(book),
						lastRead: book.lastRead,
						fileFormat: book.fileFormat,
						originKey: book.originKey,
						positionUnit: book.positionUnit,
						chapterError: book.chapterError,
						imageCount: wrote.images,
						original: wrote.original,
					},
					book,
				),
			);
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
	store: BlobBackend | null;
};

const blobPath = (sha256: string, mime: string) => `blobs/${sha256}.${IMAGE_EXT[mime] ?? "bin"}`;

async function writeBook(
	archive: BackupArchive,
	book: Book,
	readOriginal: WriteBackupOptions["readOriginal"],
	written: Written,
): Promise<{ content: boolean; images: number; original: { sha256: string } | null }> {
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

	let original: { sha256: string } | null = null;
	if (content && readOriginal && book.filePath) {
		// The content above already holds the whole book; a lost original only costs a re-parse.
		const bytes = await readOriginal(book.filePath).catch(() => null);
		if (bytes) {
			const sha256 = await sha256OfBytes(bytes);
			if (!written.originals.has(sha256)) {
				await archive.add(
					`originals/${sha256}.${book.fileFormat}`,
					{ kind: "bytes", value: new Uint8Array(bytes) },
					TEXT_FORMATS.has(book.fileFormat),
				);
				written.originals.add(sha256);
			}
			original = { sha256 };
		}
	}
	return { content: !!content, images: imageFiles.length, original };
}
