import { log } from "../../utils/log";
import { redactLocator } from "../../utils/redact";
import { bookKeys, collectionKeys } from "../db/hooks/query-keys";
import { getBook, getSourcePathsSeen, rememberSkippedSources } from "../db/queries/books";
import {
	type CollectionFolder,
	getCollectionBookIds,
	getCollectionByFolder,
	getWatchedCollections,
	setCollectionFolder,
	setCollectionWatched,
} from "../db/queries/collections";
import type { Collection } from "../db/schema";
import { queryClient } from "../query-client";
import { scheduleSyncPush } from "../sync";
import { listConnections } from "./connections";
import { trackImport, wasStopped } from "./running-imports";
import { fillDescriptionFromFolder } from "./series-json";
import {
	type CollectionShape,
	type ImportMode,
	importRemoteFiles,
	intoOrderedCollection,
	listAllFiles,
	type RemoteImportFailure,
	storageSourceFor,
} from "./storage-import";
import { type StorageFile, sourceError, sourceIdentityOf, syncablePath } from "./storage-source";

/** How a watched folder's last check went on this device. */
export type WatchStatus =
	| { kind: "checking" }
	| { kind: "checked"; added: number; failed: number }
	/** Its connection is not set up on this device, so nothing is checked here. */
	| { kind: "not-here" }
	/** The folder could not be listed; nothing changed. */
	| { kind: "unreachable"; code: string };

export type WatchSummary = { added: number; failed: number; unreachable: number };

const statuses = new Map<string, WatchStatus>();
const listeners = new Set<() => void>();

function setStatus(collectionId: string, status: WatchStatus | null) {
	if (status) statuses.set(collectionId, status);
	else statuses.delete(collectionId);
	for (const listener of listeners) listener();
}

export function subscribeWatchStatus(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export const watchStatusOf = (collectionId: string): WatchStatus | null =>
	statuses.get(collectionId) ?? null;

const codeOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function refreshLibrary() {
	void queryClient.invalidateQueries({ queryKey: bookKeys.all });
	void queryClient.invalidateQueries({ queryKey: bookKeys.covers });
	void queryClient.invalidateQueries({ queryKey: collectionKeys.all });
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * New files come in the way the folder's books are here: downloaded when they
 * all are (a folder imported with Download, or before streaming existed),
 * else streamed.
 */
async function watchImportMode(collectionId: string): Promise<ImportMode> {
	const books = await Promise.all((await getCollectionBookIds(collectionId)).map(getBook));
	const pageBooks = books.filter((book) => book?.positionUnit === "page" && !book.deleted);
	return pageBooks.length > 0 && pageBooks.every((book) => book?.filePath) ? "download" : "stream";
}

/**
 * Looks once in every watched folder (or only `collectionId`'s) and imports
 * the supported files the library has never had from there, deleted books
 * included, into the folder's collection. Reads the user's storage, never
 * writes it; a folder that cannot be listed changes nothing. Checks run one
 * after another.
 */
export function checkWatchedFolders(collectionId?: string): Promise<WatchSummary> {
	const run = queue.then(() => checkNow(collectionId));
	queue = run.catch(() => {});
	return run;
}

async function checkNow(only: string | undefined): Promise<WatchSummary> {
	const summary: WatchSummary = { added: 0, failed: 0, unreachable: 0 };
	const watched = (await getWatchedCollections()).filter((c) => !only || c.id === only);
	if (watched.length === 0) return summary;
	const connections = await listConnections();
	for (const collection of watched) {
		const connectorId = collection.sourceConnectorId ?? "";
		const path = collection.sourcePath ?? "";
		const isHere = connections.some((row) => row.id === connectorId && row.connectedHere);
		if (!isHere) {
			setStatus(collection.id, { kind: "not-here" });
			continue;
		}
		setStatus(collection.id, { kind: "checking" });
		// Tracked like a folder import, so a wipe or sign-out stops it before the next file or folder.
		const isStopped = await trackImport(connectorId, undefined, async (signal) => {
			await checkOne(collection, connectorId, path, signal, summary);
			return wasStopped(signal);
		});
		if (isStopped) break;
	}
	if (summary.added > 0) {
		refreshLibrary();
		scheduleSyncPush();
	}
	return summary;
}

async function checkOne(
	collection: Collection,
	connectorId: string,
	path: string,
	signal: AbortSignal,
	summary: WatchSummary,
): Promise<void> {
	try {
		const source = await storageSourceFor(connectorId);
		const location = source.folderAt(path);
		if (location === null) throw sourceError("SOURCE_NOT_FOUND");
		const files = await listAllFiles(source, location);
		if (signal.aborted) {
			setStatus(collection.id, null);
			return;
		}
		// A series.json put into the folder after its import still fills an empty description.
		if (await fillDescriptionFromFolder(source, path, collection.id, signal)) {
			refreshLibrary();
			scheduleSyncPush();
		}
		const seen = await seenIdentitiesOf(connectorId);
		// A file without a path that syncs could not be told apart next time, so it is left to a manual import.
		const fresh = files.filter((file) => {
			const filePath = syncablePath(file.sourcePath);
			return !file.unavailable && filePath !== null && !seen.has(sourceIdentityOf(filePath));
		});
		if (fresh.length === 0) {
			setStatus(collection.id, { kind: "checked", added: 0, failed: 0 });
			return;
		}
		// Stop watching may have been tapped while the folder was listed.
		if (!(await getWatchedCollections()).some((c) => c.id === collection.id)) {
			setStatus(collection.id, null);
			return;
		}
		const result = await importRemoteFiles({
			source,
			files: fresh,
			collectionName: collection.name,
			folderPath: path,
			mode: await watchImportMode(collection.id),
			signal,
			describeError: (err) => {
				log.warn("storage", "watch import failed", redactLocator(codeOf(err)).slice(0, 120));
				return codeOf(err);
			},
		});
		// A stopped run never reached some files: nothing of it may count as seen.
		if (wasStopped(signal)) {
			setStatus(collection.id, null);
			return;
		}
		await passOver(connectorId, fresh, result.failures).catch((err) =>
			log.warn("storage", "watch could not remember files", redactLocator(codeOf(err))),
		);
		summary.added += result.imported;
		summary.failed += result.failures.length;
		setStatus(collection.id, {
			kind: "checked",
			added: result.imported,
			failed: result.failures.length,
		});
	} catch (err) {
		summary.unreachable += 1;
		log.warn("storage", "watch check failed", redactLocator(codeOf(err)).slice(0, 120));
		setStatus(collection.id, { kind: "unreachable", code: codeOf(err) });
	}
}

/**
 * Failures that stay with the file itself, so its next check would fail the
 * same way. Anything else (the storage, the network, this device's space or
 * database, a code added later) is tried again.
 */
const FAILS_FOR_GOOD = new Set([
	"FORMAT_UNSUPPORTED",
	"FILE_EMPTY",
	"FILE_TOO_LARGE",
	"IMPORT_TOO_LARGE",
	"REMOTE_TOO_LARGE_HERE",
	"PDF_ENCRYPTED",
	"PDF_NO_TEXT",
	"PDF_DAMAGED",
	"PDF_DAMAGED_TOO_LARGE",
	"PDF_TOO_LARGE",
	"COMIC_TOO_LARGE",
	"COMIC_ENCRYPTED",
	"COMIC_DAMAGED",
	"COMIC_UNSUPPORTED",
	"COMIC_NO_PAGES",
	"ZIP_NOT_COMIC",
	"RAR_NOT_COMIC",
	"CBR_MULTIVOLUME",
	"CBR_UNSUPPORTED",
	"EPUB_INVALID",
	"EPUB_FIXED_LAYOUT",
	"IMPORT_DAMAGED",
	"IMPORT_PASSWORD",
	"IMPORT_DRM",
	"IMPORT_KFX",
	"IMPORT_UNSAFE_XML",
	"IMPORT_TOO_DEEP",
	"IMPORT_IMAGE_TOO_LARGE",
]);

/**
 * A file linked to a book from another path (its same bytes are already
 * here, and that book keeps its first path) or one that cannot be imported
 * leaves its path unseen; it would otherwise be downloaded on every check.
 */
async function passOver(
	connectorId: string,
	fresh: readonly StorageFile[],
	failures: readonly RemoteImportFailure[],
): Promise<void> {
	const retried = new Set(
		failures.filter((f) => !FAILS_FOR_GOOD.has(f.reason)).map((f) => f.file.key),
	);
	const seen = await seenIdentitiesOf(connectorId);
	const pairs = fresh.flatMap((file) => {
		const sourcePath = syncablePath(file.sourcePath);
		return sourcePath && !seen.has(sourceIdentityOf(sourcePath)) && !retried.has(file.key)
			? [{ connectorId, sourcePath }]
			: [];
	});
	await rememberSkippedSources(pairs);
}

async function seenIdentitiesOf(connectorId: string): Promise<Set<string>> {
	return new Set([...(await getSourcePathsSeen(connectorId))].map(sourceIdentityOf));
}

let startedOnOpen = false;

/** Once per app start: the watch looks at its folders when the app opens. */
export function checkWatchedFoldersOnOpen(onDone: (summary: WatchSummary) => void): void {
	if (startedOnOpen) return;
	startedOnOpen = true;
	checkWatchedFolders()
		.then(onDone)
		.catch((err) => log.warn("storage", "watch on open failed", redactLocator(codeOf(err))));
}

/**
 * Watch on: the folder's collection (the one an import of it made, else a new
 * one named after it) gets the folder's new files from now on, starting now.
 * A series joined from another folder is watched at this one, never its old one.
 */
export async function watchFolder(
	folder: CollectionFolder,
	name: string,
	shape?: CollectionShape,
): Promise<string> {
	const id = await intoOrderedCollection(name, [], folder, shape);
	if ((await getCollectionByFolder(folder))?.id !== id) await setCollectionFolder(id, folder);
	await setCollectionWatched(id, true);
	refreshLibrary();
	scheduleSyncPush();
	void checkWatchedFolders(id).catch(() => {});
	return id;
}

/** Watch off: the collection and its books stay as they are. */
export async function unwatchFolder(collectionId: string): Promise<void> {
	await setCollectionWatched(collectionId, false);
	setStatus(collectionId, null);
	refreshLibrary();
	scheduleSyncPush();
}

type WatchToast = { kind: "success" | "warning" | "info"; message: string };

/** What a check tells the reader, when it has something to tell. */
export function watchSummaryToast(summary: WatchSummary): WatchToast | null {
	if (summary.unreachable > 0) {
		return {
			kind: "warning",
			message:
				summary.unreachable === 1
					? "A watched folder couldn't be reached. Nothing in it changed."
					: `${summary.unreachable} watched folders couldn't be reached. Nothing in them changed.`,
		};
	}
	if (summary.added > 0) {
		return {
			kind: "success",
			message:
				summary.added === 1
					? "Added 1 new book from a watched folder"
					: `Added ${summary.added} new books from watched folders`,
		};
	}
	return null;
}

/** A check the reader asked for always answers, also when nothing is new. */
export function manualWatchToast(summary: WatchSummary): WatchToast {
	const said = watchSummaryToast(summary);
	if (said) return said;
	if (summary.failed > 0)
		return {
			kind: "warning",
			message:
				summary.failed === 1
					? "A new file in a watched folder couldn't be added"
					: `${summary.failed} new files in watched folders couldn't be added`,
		};
	return { kind: "info", message: "No new files in your watched folders" };
}
