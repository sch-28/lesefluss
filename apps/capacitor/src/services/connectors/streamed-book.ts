import { type ConnectorKind, isSafeStoragePath } from "@lesefluss/core";
import { type AttachOutcome, addFileToPageBook } from "../book-import/page-book-link";
import { assertCanStore } from "../book-import/sources/plan-import";
import { addTextOriginal } from "../book-import/text-original";
import { bookKeys } from "../db/hooks/query-keys";
import { getBook, updateBook } from "../db/queries/books";
import { setPageBookFingerprint } from "../db/queries/page-books";
import type { Book } from "../db/schema";
import { platformBackend, releaseOriginal } from "../originals";
import type { ByteSource } from "../originals/paths";
import { freeBytes } from "../originals/stream";
import { isPageBook, pageCountOf } from "../page-books";
import { queryClient } from "../query-client";
import { extensionOf } from "./formats";
import { type PlaceConnection, placeConnectionOf } from "./place-binding";
import { openStreamedFile, probeFile, type StreamFormat } from "./remote-file";
import {
	assertImportableSize,
	downloadedPicked,
	importCapOf,
	storageSourceFor,
} from "./storage-import";
import {
	type PageStream,
	type StorageFile,
	type StorageSource,
	sourceError,
} from "./storage-source";

type SourcedBook = Pick<
	Book,
	"id" | "title" | "positionUnit" | "sourceConnectorId" | "sourcePath" | "deleted"
> &
	Partial<
		Pick<
			Book,
			| "originalFormat"
			| "fileFormat"
			| "isCopy"
			| "copyConnectorId"
			| "copyPath"
			| "copyOwnerId"
			| "copyPlaceWithheld"
		>
	>;

/** A connection and a file in it, as a book's pages are read from. */
export type StoragePlace = { connectorId: string; path: string };

/** A page book with a place in the user's storage. */
export const hasStoragePlace = (book: SourcedBook) =>
	book.positionUnit === "page" && !book.deleted && !!book.sourceConnectorId && !!book.sourcePath;

/**
 * A book whose own file has a place in the user's storage: a page book reads
 * its pages there, a text book only keeps its original there.
 */
export const hasFilePlace = (book: SourcedBook) =>
	hasStoragePlace(book) ||
	(!book.deleted && !book.isCopy && !!book.sourceConnectorId && !!book.sourcePath);

/** A page copy whose origin owner keeps it in their storage, told or withheld by the pull. */
export const hasCopyPlace = (book: SourcedBook) =>
	book.positionUnit === "page" &&
	!book.deleted &&
	!!book.isCopy &&
	((!!book.copyConnectorId && !!book.copyPath) || !!book.copyPlaceWithheld);

/**
 * Where a book's place in storage stands on this device: none, not known yet,
 * reachable here, or not. A copy also needs access (no connection its owner
 * gave this account), misses its file (a path that leaves the connection), or
 * is no longer shared (the server withholds its place from a former member).
 */
export type StorageReach =
	| "none"
	| "checking"
	| "here"
	| "not-here"
	| "needs-access"
	| "file-missing"
	| "no-longer-shared";

type ReachConnection = PlaceConnection & { kind?: ConnectorKind; connectedHere: boolean };

export function storageReachOf(
	book: SourcedBook,
	connections: readonly ReachConnection[] | undefined,
): StorageReach {
	if (hasCopyPlace(book)) return copyReachOf(book, connections);
	if (!hasStoragePlace(book)) return "none";
	if (!connections) return "checking";
	return placeConnectionOf(book, connections)?.connectedHere ? "here" : "not-here";
}

function copyReachOf(
	book: SourcedBook,
	connections: readonly ReachConnection[] | undefined,
): StorageReach {
	if (book.copyPlaceWithheld) return "no-longer-shared";
	if (!connections) return "checking";
	const row = placeConnectionOf(book, connections);
	if (!row) return "needs-access";
	if (!isSafeStoragePath(book.copyPath, row.kind ?? "s3")) return "file-missing";
	return row.connectedHere ? "here" : "not-here";
}

/** Where a book reachable here is read from: for a copy, through the bound connection's own id. */
export function storagePlaceOf(
	book: SourcedBook,
	connections: readonly ReachConnection[] | undefined,
): StoragePlace | null {
	if (storageReachOf(book, connections) !== "here" || !connections) return null;
	if (!book.isCopy) {
		return { connectorId: book.sourceConnectorId ?? "", path: book.sourcePath ?? "" };
	}
	const row = placeConnectionOf(book, connections);
	return row && book.copyPath ? { connectorId: row.id, path: book.copyPath } : null;
}

/**
 * Whether a place's file is known to be absent: the source refuses its path
 * (outside the connection's folder or catalog) or the storage answers it is
 * not there or not for this key. Any other failure leaves it to the read.
 */
export async function isStorageFileMissing(
	book: SourcedBook,
	place: StoragePlace,
): Promise<boolean> {
	try {
		const source = await storageSourceFor(place.connectorId);
		await source.sizeOf(storageFileOf(source, book, place.path));
		return false;
	} catch (err) {
		const code = err instanceof Error ? err.message : "";
		return MISSING_CODES.has(code);
	}
}

const MISSING_CODES = new Set(["SOURCE_NOT_FOUND", "SOURCE_NO_PERMISSION", "SOURCE_REFUSED"]);

/**
 * The book's file in the user's storage, as `source` names it. A catalog's
 * file is named by the book, with the format the book was imported as: an
 * EPUB packed without its `mimetype` first is told from a comic by its name.
 */
export function storageFileOf(
	source: StorageSource,
	book: SourcedBook,
	path = book.sourcePath ?? "",
): StorageFile {
	const known = knownFormatOf({
		originalFormat: book.originalFormat ?? null,
		fileFormat: book.fileFormat ?? "txt",
	});
	const name =
		source.kind === "s3"
			? (path.split("/").pop() ?? path)
			: known
				? `${book.title}.${known}`
				: book.title;
	const file = source.fileAt(path, name);
	if (!file) throw sourceError("SOURCE_NOT_FOUND");
	return file;
}

/** A pulled row says `txt` until its file lands. */
export const knownFormatOf = (book: Pick<Book, "originalFormat" | "fileFormat">) =>
	book.originalFormat ?? (book.fileFormat === "txt" ? null : book.fileFormat);

/** What streaming needs of the open book: its page count and format decide whether a full read proves its fingerprint. */
type StreamedBook = SourcedBook & Pick<Book, "wordCount" | "originalFormat" | "fileFormat">;

type Opened =
	| { format: StreamFormat; bytes: ByteSource; pages?: never }
	| { format: "pse"; pages: PageStream; bytes?: never };

/** A whole file that cannot be read in parts is read page by page instead, where the catalog serves its pages. */
async function openFileOrPages(
	source: StorageSource,
	book: StreamedBook,
	path: string,
	onFingerprint: (sha: string) => void,
): Promise<Opened> {
	try {
		return await openStreamedFile(source, storageFileOf(source, book, path), { onFingerprint });
	} catch (err) {
		const code = err instanceof Error ? err.message : "";
		const pages =
			code === "STREAM_KEEP_OFFLINE" || code === "SOURCE_NO_RANGES"
				? source.pageStream?.(path)
				: null;
		if (!pages) throw err;
		return { format: "pse", pages };
	}
}

/**
 * A page book's file read from the user's storage as its pages need it,
 * shaped like the reader's `PagesFile`. The first open reads the file's
 * first part (its size and format) and is reused; a failed one is tried
 * afresh. Reading never writes the book, except a fingerprint the book did
 * not have, once the whole file was read and its pages were the book's.
 */
export function streamedBookFile(
	book: StreamedBook,
	place: StoragePlace = { connectorId: book.sourceConnectorId ?? "", path: book.sourcePath ?? "" },
) {
	let opening: Promise<Opened> | null = null;
	let isMatched = false;
	let proven: string | null = null;
	const knownFormat = knownFormatOf(book);
	const land = () => {
		if (!isMatched || !proven) return;
		const sha = proven;
		proven = null;
		void setPageBookFingerprint(book.id, sha)
			.then(() => queryClient.invalidateQueries({ queryKey: bookKeys.detail(book.id) }))
			.catch(() => {});
	};
	const open = () => {
		opening ??= (async () => {
			const source = await storageSourceFor(place.connectorId);
			return openFileOrPages(source, book, place.path, (sha) => {
				proven = sha;
				land();
			});
		})();
		opening.catch(() => {
			opening = null;
		});
		return opening;
	};
	return {
		key: `stream:${place.connectorId}:${place.path}`,
		format: async () => (await open()).format,
		open: async () => {
			const { bytes } = await open();
			if (!bytes) throw new Error("STREAM_KEEP_OFFLINE");
			return bytes;
		},
		openPageStream: async () => {
			const { pages } = await open();
			if (!pages) throw new Error("STREAM_KEEP_OFFLINE");
			return { stream: pages, pageCount: pageCountOf(book) };
		},
		hold: () => () => {},
		matched: () => {
			void open().then(({ format }) => {
				isMatched = knownFormat === null || knownFormat === format;
				land();
			});
		},
	};
}

/** Why a kept book can't be read from the user's storage again, so freeing its file would leave it unreadable. */
export type StreamBlock = "cbr" | "too-large" | "no-ranges";

const STREAM_BLOCK_OF: Record<string, StreamBlock> = {
	STREAM_KEEP_OFFLINE: "cbr",
	IMPORT_TOO_LARGE: "too-large",
	SOURCE_NO_RANGES: "no-ranges",
};

/** Opens the book's storage file the way the reader does; null when it streams, any other failure throws. */
export async function streamBlockOf(book: StreamedBook): Promise<StreamBlock | null> {
	try {
		await streamedBookFile(book).format();
		return null;
	} catch (err) {
		const block = STREAM_BLOCK_OF[err instanceof Error ? err.message : ""];
		if (!block) throw err;
		return block;
	}
}

export type KeepOfflineOptions = {
	signal?: AbortSignal;
	/** The download's bytes so far, of `total`, then the copy into the app's files as a share. */
	onProgress?: (progress: { received: number; total: number; copied: number | null }) => void;
};

/**
 * Keep offline: the whole file from the user's storage, checked against the
 * import limits and the free space before a byte is downloaded, then added
 * to the book like a file picked on the device (its fingerprint must be the
 * book's, or, for a book without one, its pages must be). A text book keeps
 * it as its original. The download is dropped either way.
 */
export async function keepBookOffline(
	book: Book,
	{ signal, onProgress }: KeepOfflineOptions = {},
): Promise<AttachOutcome> {
	if (!hasFilePlace(book)) throw sourceError("SOURCE_NOT_FOUND");
	const source = await storageSourceFor(book.sourceConnectorId ?? "");
	const file = storageFileOf(source, book);
	// A storage that sends no parts still has its file kept: then its size and the book's format must do.
	const probed = await probeFile(source, file, signal).catch((err: unknown) => {
		if (err instanceof Error && err.message === "SOURCE_NO_RANGES") return null;
		throw err;
	});
	const total = probed?.total ?? (await source.sizeOf(file));
	if (total === null) throw sourceError("SOURCE_BAD_ANSWER");
	const extension = probed?.format ?? knownFormatOf(book) ?? extensionOf(file.name);
	const named: StorageFile = {
		...file,
		name: `${book.id}.${extension}`,
		mimeType: undefined,
		size: total,
	};
	assertImportableSize(named, total);
	const cap = importCapOf(named.name);
	if (total > cap) throw new Error("REMOTE_TOO_LARGE_HERE");
	// Unlike an import, a small file is kept too: the book reads its pages from it.
	assertCanStore(total, { hasStore: !!platformBackend(), freeBytes: await freeBytes() });
	const downloaded = await source.download(named, {
		maxBytes: Math.min(cap, total),
		signal,
		onBytes: (received) => onProgress?.({ received, total, copied: null }),
	});
	try {
		if (downloaded.size !== total) throw sourceError("SOURCE_BAD_ANSWER");
		if (!isPageBook(book))
			return await addTextOriginal(
				book.id,
				downloadedPicked(named, downloaded),
				book.originalFormat ?? extension,
				signal,
			);
		return await addFileToPageBook(book, downloadedPicked(named, downloaded), {
			signal,
			onProgress: (pct) => onProgress?.({ received: total, total, copied: pct }),
		});
	} finally {
		await downloaded.discard();
	}
}

/**
 * Keep offline off: the book forgets its file on this device and reads from
 * the user's storage again. The file itself goes once nothing holds it.
 * `heldByCloud`: the caller checked Lesefluss cloud holds the file, so a book
 * without a storage place may forget it too and downloads it when needed.
 */
export async function stopKeepingOffline(
	bookId: string,
	{ heldByCloud = false }: { heldByCloud?: boolean } = {},
): Promise<void> {
	const row = await getBook(bookId);
	if (!row?.filePath || row.deleted || !(heldByCloud || hasStoragePlace(row))) return;
	await updateBook(bookId, { filePath: null, originalSha256: null }, undefined, {
		isDeviceLocal: true,
	});
	await releaseOriginal(row.filePath, bookId).catch(() => {});
	void queryClient.invalidateQueries({ queryKey: bookKeys.filePath(bookId), exact: true });
	void queryClient.invalidateQueries({ queryKey: bookKeys.detail(bookId) });
	void queryClient.invalidateQueries({ queryKey: bookKeys.all, exact: true });
}
