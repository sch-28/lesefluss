import { Capacitor } from "@capacitor/core";
import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { IS_DESKTOP } from "../../utils/platform";
import { runSequential, type SequentialProgress } from "../batch/run-sequential";
import { commitStagedImport, parsePickedFile, type StagedImport } from "../book-import";
import {
	attachImportToPageBook,
	findCopyForImport,
	findPageBookForImport,
} from "../book-import/page-book-link";
import type { PickedFile } from "../book-import/sources/file-picker";
import { assertCanStore, isCbr, routeOf } from "../book-import/sources/plan-import";
import { readNativeFile, readWebFile } from "../book-import/sources/read-file";
import { adoptBookSource, getBookIdsBySource } from "../db/queries/books";
import {
	appendBooksToCollection,
	type CollectionFolder,
	createCollectionWithBooks,
	getCollectionByFolder,
	getCollections,
	normalizeCollectionName,
	setCollectionFolder,
} from "../db/queries/collections";
import { platformBackend } from "../originals";
import { convertCbrNative, copyFile, copyNative, freeBytes } from "../originals/stream";
import type { DownloadedFile } from "./connector-http";
import { extensionOf } from "./formats";
import { opdsSource } from "./opds-source";
import { s3Source } from "./s3-source";
import { loadConnectorConfig } from "./secrets";
import {
	MAX_PAGES,
	naturalOrder,
	type StorageFile,
	type StorageSource,
	sourceError,
	sourceIdentityOf,
	syncablePath,
} from "./storage-source";

/** The download's share of the progress bar; the parse fills the rest. */
const DOWNLOAD_SHARE = 50;

export async function storageSourceFor(connectorId: string): Promise<StorageSource> {
	const config = await loadConnectorConfig(connectorId);
	if (!config) throw sourceError("SOURCE_NOT_SET_UP");
	return config.kind === "s3" ? s3Source(connectorId, config) : opdsSource(connectorId, config);
}

/** The most bytes the import takes of a file with this name: the page-file cap for a PDF or comic, else the text limit. */
export function importCapOf(name: string): number {
	// A browser tab holds a download in memory whole, so it fetches only files the size of a text import.
	if (!Capacitor.isNativePlatform() && !IS_DESKTOP) return TEXT_IMPORT_MAX_BYTES;
	const ext = extensionOf(name);
	if (ext === "pdf") return PAGE_FILE_CAPS.pdf;
	if (ext === "cbz" || ext === "cbr") return PAGE_FILE_CAPS.cbz;
	return TEXT_IMPORT_MAX_BYTES;
}

/** Throws the import's own too-large code for a size it will not take, before any download. */
export function assertImportableSize(
	file: Pick<StorageFile, "name" | "mimeType">,
	size: number,
): { stored: boolean } {
	if (isCbr(file)) {
		if (size > PAGE_FILE_CAPS.cbz) throw new Error("COMIC_TOO_LARGE");
		return { stored: true };
	}
	return { stored: routeOf({ name: file.name, mimeType: file.mimeType, size }).kind === "stored" };
}

export function downloadedPicked(file: StorageFile, downloaded: DownloadedFile): PickedFile {
	const base = { name: file.name, mimeType: file.mimeType, size: downloaded.size };
	const path = downloaded.nativePath;
	if (path) {
		return {
			...base,
			readWhole: () => readNativeFile(path),
			copyInto: (backend, options) => copyNative(path, backend, options),
			convertCbr: (backend, options) => convertCbrNative(path, backend, options),
		};
	}
	const blob = new File([downloaded.blob ?? new Blob()], file.name, {
		type: file.mimeType ?? downloaded.contentType ?? "",
	});
	return {
		...base,
		readWhole: () => readWebFile(blob),
		copyInto: (backend, options) => copyFile(blob, backend, options),
	};
}

export type RemoteImportOptions = { signal?: AbortSignal; onProgress?: (pct: number) => void };

/**
 * Download one file and parse it like a picked one. The size is checked
 * against the import limits before the download and again while it runs; the
 * downloaded copy is dropped once the parse has what it needs.
 */
export async function stageRemoteFile(
	source: StorageSource,
	file: StorageFile,
	{ signal, onProgress }: RemoteImportOptions = {},
): Promise<StagedImport> {
	if (file.unavailable) throw new Error("FORMAT_UNSUPPORTED");
	const size = file.size ?? (await source.sizeOf(file));
	const cap = importCapOf(file.name);
	if (size !== null) {
		const { stored } = assertImportableSize(file, size);
		if (size > cap) throw new Error("REMOTE_TOO_LARGE_HERE");
		// Refused before its bytes land in the download cache.
		if (stored)
			assertCanStore(size, { hasStore: !!platformBackend(), freeBytes: await freeBytes() });
	}
	const downloaded = await source.download(file, {
		maxBytes: cap,
		signal,
		onBytes: (bytes) => onProgress?.(Math.round((bytes / (size ?? cap)) * DOWNLOAD_SHARE)),
	});
	try {
		const staged = await parsePickedFile(downloadedPicked(file, downloaded), {
			signal,
			onProgress: (pct) =>
				onProgress?.(DOWNLOAD_SHARE + Math.round((pct * (100 - DOWNLOAD_SHARE)) / 100)),
		});
		return {
			...staged,
			extras: {
				...staged.extras,
				sourceConnectorId: source.connectorId,
				sourcePath: syncablePath(file.sourcePath) ?? undefined,
			},
		};
	} finally {
		await downloaded.discard();
	}
}

/** Every file directly in a folder or feed, across its pages, in the source's order. */
export async function listAllFiles(
	source: StorageSource,
	location: string,
): Promise<StorageFile[]> {
	const files = new Map<string, StorageFile>();
	const seenCursors = new Set<string>();
	let cursor: string | null = null;
	for (let page = 0; page < MAX_PAGES; page++) {
		const listed = await source.list(location, cursor);
		for (const entry of listed.entries)
			if (entry.kind === "file" && !files.has(entry.key)) files.set(entry.key, entry);
		cursor = listed.cursor;
		// A feed whose next link points back would list the same files again.
		if (!cursor || seenCursors.has(cursor)) break;
		seenCursors.add(cursor);
	}
	const list = [...files.values()];
	return source.sortsByName ? list.sort((a, b) => naturalOrder(a.name, b.name)) : list;
}

export type RemoteImportFailure = { file: StorageFile; reason: string };

export type RemoteImportResult = {
	imported: number;
	/** Already in the library, by path or by the file itself: linked, not imported again. */
	alreadyHad: number;
	failures: RemoteImportFailure[];
	cancelled: boolean;
	/** Set when the run made a collection of what it imported. */
	collectionId: string | null;
};

export type RemoteBatchOptions = {
	source: StorageSource;
	files: StorageFile[];
	/** One ordered collection of these files, in this order. */
	collectionName?: string;
	/** The folder they were listed from (`StorageSource.folderPath`): its collection is found by it. */
	folderPath?: string | null;
	describeError: (err: unknown) => string;
	signal?: AbortSignal;
	onProgress?: (progress: SequentialProgress) => void;
	onFileProgress?: (pct: number) => void;
};

/**
 * Import files one at a time. A file already imported from the same path is
 * not downloaded at all; one whose bytes match a book here is not added twice.
 * One file failing leaves the rest running; a cancel stops the one in flight
 * without writing it.
 */
export async function importRemoteFiles({
	source,
	files,
	collectionName,
	folderPath,
	describeError,
	signal,
	onProgress,
	onFileProgress,
}: RemoteBatchOptions): Promise<RemoteImportResult> {
	const known = new Map(
		[...(await getBookIdsBySource(source.connectorId))].map(([path, id]) => [
			sourceIdentityOf(path),
			id,
		]),
	);
	const bookIdByKey = new Map<string, string>();
	let alreadyHad = 0;
	const brokenOff = new Set<string>();

	const run = await runSequential({
		items: files,
		label: (file) => file.name,
		describeError,
		onProgress,
		isCancelled: () => !!signal?.aborted,
		run: async (file) => {
			const knownId = known.get(sourceIdentityOf(syncablePath(file.sourcePath) ?? ""));
			if (knownId) {
				bookIdByKey.set(file.key, knownId);
				alreadyHad += 1;
				return;
			}
			const staged = await stageRemoteFile(source, file, {
				signal,
				onProgress: onFileProgress,
			}).catch((err: unknown) => {
				if (signal?.aborted) brokenOff.add(file.key);
				throw err;
			});
			try {
				if (signal?.aborted) {
					brokenOff.add(file.key);
					throw new Error("CANCELLED");
				}
				const path = syncablePath(file.sourcePath);
				const copy = await findCopyForImport(staged);
				if (copy) {
					if (path) await adoptBookSource(copy.id, source.connectorId, path);
					bookIdByKey.set(file.key, copy.id);
					alreadyHad += 1;
					return;
				}
				const pageBook = await findPageBookForImport(staged);
				if (pageBook && (await attachImportToPageBook(pageBook, staged)) === "attached") {
					if (path) await adoptBookSource(pageBook.id, source.connectorId, path);
					bookIdByKey.set(file.key, pageBook.id);
					return;
				}
				const book = await commitStagedImport(staged);
				bookIdByKey.set(file.key, book.id);
			} finally {
				staged.cleanup?.();
			}
		},
	});

	const bookIds = files.flatMap((f) => bookIdByKey.get(f.key) ?? []);
	let collectionId: string | null = null;
	if (collectionName && bookIds.length > 0) {
		const folder = folderPath ? { connectorId: source.connectorId, path: folderPath } : null;
		collectionId = await intoOrderedCollection(collectionName, bookIds, folder);
	}
	return {
		imported: run.succeeded - alreadyHad,
		alreadyHad,
		// The file a cancel broke off is not a failure.
		failures: run.failures
			.filter(({ item }) => !brokenOff.has(item.key))
			.map(({ item, reason }) => ({ file: item, reason: item.unavailable ?? reason })),
		cancelled: run.cancelled || !!signal?.aborted,
		collectionId,
	};
}

/**
 * A folder imported again fills the ordered collection its first import made
 * instead of making a second: found by the folder, so a renamed one still is.
 * One made before collections remembered their folder is found by its name
 * and remembers it from then on.
 */
export async function intoOrderedCollection(
	name: string,
	bookIds: string[],
	folder: CollectionFolder | null,
): Promise<string> {
	const byFolder = folder ? await getCollectionByFolder(folder) : null;
	const wanted = normalizeCollectionName(name);
	const existing =
		byFolder ??
		(await getCollections()).find(
			(c) => c.ordered && !c.seriesKey && c.name === wanted && !(folder && c.sourcePath),
		);
	if (!existing) {
		const created = await createCollectionWithBooks(name, bookIds, { ordered: true });
		if (folder) await setCollectionFolder(created.id, folder);
		return created.id;
	}
	if (folder && !existing.sourcePath) await setCollectionFolder(existing.id, folder);
	if (bookIds.length > 0) await appendBooksToCollection(existing.id, bookIds);
	return existing.id;
}
