import { Capacitor } from "@capacitor/core";
import { normalizeSeriesKey, PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { IS_DESKTOP } from "../../utils/platform";
import { runSequential, type SequentialProgress } from "../batch/run-sequential";
import { commitStagedImport, parsePickedFile, type StagedImport } from "../book-import";
import {
	attachImportToPageBook,
	findCopyForImport,
	findPageBookForImport,
} from "../book-import/page-book-link";
import { parse } from "../book-import/pipeline";
import type { PickedFile } from "../book-import/sources/file-picker";
import { assertCanStore, isCbr, routeOf } from "../book-import/sources/plan-import";
import { readNativeFile, readWebFile } from "../book-import/sources/read-file";
import { adoptBookSource, getBookIdsBySource } from "../db/queries/books";
import { getCollectionEntries } from "../db/queries/collection-entries";
import {
	addBooksToCollection,
	appendBooksToCollection,
	type CollectionFolder,
	createCollectionWithBooks,
	fillCollectionSlot,
	getCollectionByFolder,
	getCollectionMembers,
	getCollections,
	type ImportSlot,
	normalizeCollectionName,
	setCollectionDisplay,
	setCollectionFolder,
	setMembershipOrder,
} from "../db/queries/collections";
import { platformBackend } from "../originals";
import { convertCbrNative, copyFile, copyNative, freeBytes } from "../originals/stream";
import type { DownloadedFile } from "./connector-http";
import { extensionOf } from "./formats";
import { opdsSource } from "./opds-source";
import { openStreamedFile } from "./remote-file";
import { trackImport, wasStopped } from "./running-imports";
import { s3Source } from "./s3-source";
import { loadConnectorConfig } from "./secrets";
import { fillDescriptionFromFolder } from "./series-json";
import { cachedStage, rememberStage } from "./staged-cache";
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
		return { ...staged, extras: { ...staged.extras, ...sourceExtras(source, file) } };
	} finally {
		await downloaded.discard();
	}
}

/** Stream: read only what the library shows and keep no file. Download: keep the whole file here, as before. */
export type ImportMode = "stream" | "download";

/** Why a file cannot be streamed in, so it is downloaded as before. */
const DOWNLOAD_INSTEAD = new Set([
	"SOURCE_NO_RANGES",
	"STREAM_KEEP_OFFLINE",
	"STREAM_TEXT_BOOK",
	"PDF_HAS_TEXT",
]);

const isStreamablePageFile = ({ name, mimeType }: Pick<StorageFile, "name" | "mimeType">) =>
	!isCbr({ name, mimeType }) && /\.(pdf|cbz)$/i.test(name);

/**
 * A CBZ or scanned PDF read by ranges for what the library shows (its
 * directory, ComicInfo, the cover and the page count) and kept nowhere: the
 * book streams from the storage when it is read. Null when the file must be
 * downloaded instead: another format, a PDF with text, a storage without
 * ranges, or a file the book could not find again by its path. What a parse
 * found is kept, so a file previewed in the browser is not read again.
 */
export async function stageStreamedFile(
	source: StorageSource,
	file: StorageFile,
	{ signal, onProgress }: RemoteImportOptions = {},
): Promise<StagedImport | null> {
	if (file.unavailable) throw new Error("FORMAT_UNSUPPORTED");
	if (!isStreamablePageFile(file)) return null;
	const path = syncablePath(file.sourcePath);
	if (path === null || !source.fileAt(path, file.name)) return null;
	const cached = cachedStage(source, file);
	if (cached) return { payload: cached, extras: sourceExtras(source, file) };
	try {
		const opened = await openStreamedFile(source, file, { readAhead: 0, signal });
		if (opened.format === "epub") return null;
		const staged = await parse(
			{ kind: "range", source: opened.bytes, fileName: file.name, mimeType: file.mimeType },
			{},
			onProgress,
			{ pageBookOnly: true, streamed: true },
		);
		rememberStage(source, file, staged.payload);
		if (signal?.aborted) throw new Error("CANCELLED");
		return { ...staged, extras: sourceExtras(source, file) };
	} catch (err) {
		if (err instanceof Error && DOWNLOAD_INSTEAD.has(err.message)) return null;
		throw err;
	}
}

/**
 * The cover of a CBZ or scanned PDF in the storage, read by the same ranges
 * as a streamed import (which then reads nothing again). Null when it has
 * none or must be downloaded to be read; a failed read throws.
 */
export async function coverPreviewOf(
	source: StorageSource,
	file: StorageFile,
	signal?: AbortSignal,
): Promise<string | null> {
	if (file.unavailable || !isStreamablePageFile(file)) return null;
	const staged = await stageStreamedFile(source, file, { signal });
	return staged?.payload.coverImage ?? null;
}

/** The size a listing gives for a file, where it is the file's own: a catalog's is only its word. */
export const listedSizeOf = (source: StorageSource, file: StorageFile): number | null =>
	source.kind === "s3" ? file.size : null;

const sourceExtras = (source: StorageSource, file: StorageFile) => ({
	sourceConnectorId: source.connectorId,
	sourcePath: syncablePath(file.sourcePath) ?? undefined,
	sourceSize: listedSizeOf(source, file) ?? undefined,
});

/** A file staged the way the reader chose: streamed when it can be, else downloaded. */
export async function stageStorageFile(
	source: StorageSource,
	file: StorageFile,
	mode: ImportMode,
	options: RemoteImportOptions = {},
): Promise<StagedImport> {
	const streamed = mode === "stream" ? await stageStreamedFile(source, file, options) : null;
	return streamed ?? stageRemoteFile(source, file, options);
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
	/** The book each file landed in, new or already there, in the files' order. */
	bookIds: string[];
};

/** A new collection's kind and how the library shows it; one card by default. */
export type CollectionShape = { series?: boolean; display?: "card" | "shelf" };

export type RemoteBatchOptions = {
	source: StorageSource;
	files: StorageFile[];
	/** One ordered collection of these files, in this order. */
	collectionName?: string;
	/** A collection that exists: the files join it at its end, already-imported ones too. */
	intoCollectionId?: string;
	/** An empty place in that collection: a single file takes it. */
	intoSlot?: ImportSlot;
	/** How a new collection is made; a folder's existing collection keeps its own. */
	collectionShape?: CollectionShape;
	/** The folder they were listed from (`StorageSource.folderPath`): its collection is found by it. */
	folderPath?: string | null;
	mode: ImportMode;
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
export function importRemoteFiles(options: RemoteBatchOptions): Promise<RemoteImportResult> {
	return trackImport(options.source.connectorId, options.signal, (signal) =>
		importEach({ ...options, signal }),
	);
}

async function importEach({
	source,
	files,
	collectionName,
	intoCollectionId,
	intoSlot,
	collectionShape,
	folderPath,
	mode,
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
			const staged = await stageStorageFile(source, file, mode, {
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
	if (intoCollectionId && bookIds.length > 0 && !wasStopped(signal)) {
		if (intoSlot && bookIds.length === 1) await fillCollectionSlot(intoSlot, bookIds[0]);
		else await appendBooksToCollection(intoCollectionId, bookIds);
		collectionId = intoCollectionId;
	} else if (collectionName && bookIds.length > 0 && !wasStopped(signal)) {
		const folder = folderPath ? { connectorId: source.connectorId, path: folderPath } : null;
		collectionId = await intoOrderedCollection(collectionName, bookIds, folder, {
			...collectionShape,
			byName: source.sortsByName,
		});
		if (folderPath) await fillDescriptionFromFolder(source, folderPath, collectionId, signal);
	}
	if (bookIds.length > 0) {
		// Lazy: the queue sends through sync, which the import path must not load.
		void import("./storage-fingerprint-queue")
			.then((queue) => queue.kickFingerprintQueue())
			.catch(() => {});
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
		bookIds,
	};
}

/**
 * A folder imported again fills the ordered collection its first import made
 * instead of making a second: found by the folder, so a renamed one still is.
 * One made before collections remembered their folder is found by its name
 * and remembers it from then on. A new one shows as one card in the library.
 */
export async function intoOrderedCollection(
	name: string,
	bookIds: string[],
	folder: CollectionFolder | null,
	{ byName = false, series = false, display = "card" }: CollectionShape & { byName?: boolean } = {},
): Promise<string> {
	const byFolder = folder ? await getCollectionByFolder(folder) : null;
	const wanted = normalizeCollectionName(name);
	const seriesKey = series ? normalizeSeriesKey(wanted) : null;
	// A series of the same name is joined, keeping its look and its folder.
	const existing =
		byFolder ??
		(await getCollections()).find((c) =>
			series
				? c.seriesKey === seriesKey
				: c.ordered && !c.seriesKey && c.name === wanted && !(folder && c.sourcePath),
		);
	if (!existing) {
		const created = await createCollectionWithBooks(name, bookIds, { ordered: true, series });
		// A whole folder as loose books would flood the library list (user decision, LESE-365).
		if (display === "card") await setCollectionDisplay(created.id, "card");
		if (folder) await setCollectionFolder(created.id, folder);
		return created.id;
	}
	if (folder && !existing.sourcePath) await setCollectionFolder(existing.id, folder);
	if (bookIds.length === 0) return existing.id;
	const placed =
		byName && existing.ordered && folder && (await placeInNameOrder(existing.id, bookIds, folder));
	if (!placed) await appendBooksToCollection(existing.id, bookIds);
	return existing.id;
}

const fileNameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * New files of a folder collection still numbered 1..N in file-name order
 * (as its import made it) take their places by name, and the members after
 * them move down one. False, leaving the caller to append, when the reader
 * reordered it, it holds entries or books not from this folder's connection.
 */
async function placeInNameOrder(
	collectionId: string,
	bookIds: readonly string[],
	folder: CollectionFolder,
): Promise<boolean> {
	const [members, entries, byPath] = await Promise.all([
		getCollectionMembers(collectionId),
		getCollectionEntries(collectionId),
		getBookIdsBySource(folder.connectorId),
	]);
	if (entries.length > 0) return false;
	const nameById = new Map([...byPath].map(([path, id]) => [id, fileNameOf(path)]));
	const memberIds = new Set(members.map((m) => m.bookId));
	const fresh = [...new Set(bookIds)].filter((id) => !memberIds.has(id));
	const all = [...members.map((m) => m.bookId), ...fresh];
	if (!all.every((id) => nameById.has(id))) return false;
	const byName = (a: string, b: string) =>
		naturalOrder(nameById.get(a) ?? "", nameById.get(b) ?? "");
	const isNameNumbered = members.every(
		(m, i) => m.seriesIndex === i + 1 && (i === 0 || byName(members[i - 1].bookId, m.bookId) <= 0),
	);
	if (!isNameNumbered) return false;
	const order = all.sort(byName);
	const numberOf = new Map(order.map((id, i) => [id, i + 1]));
	const moved = members.filter((m) => numberOf.get(m.bookId) !== m.seriesIndex);
	if (moved.length > 0)
		await setMembershipOrder(
			collectionId,
			moved.map((m) => ({
				bookId: m.bookId,
				seriesIndex: numberOf.get(m.bookId) ?? null,
				position: m.position,
			})),
		);
	if (fresh.length > 0) await addBooksToCollection(collectionId, fresh, undefined, numberOf);
	return true;
}
