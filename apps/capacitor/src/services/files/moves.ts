import { useSyncExternalStore } from "react";
import { log } from "../../utils/log";
import { moveToYourStorage, stopBeforeStored } from "../connectors/file-location";
import { keepBookOffline } from "../connectors/streamed-book";
import { bookKeys, syncKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import type { Book } from "../db/schema";
import { queryClient } from "../query-client";
import {
	type DownloadFailure,
	DownloadStop,
	downloadOriginalFile,
} from "../sync/original-download";
import { forgetOriginalUpload, isOnline, startOriginalUpload } from "../sync/original-upload";
import { stopSyncingFile } from "../sync/synced-files";
import type { NewBooksPlace } from "./default-place";
import { type MoveProgress, moveToConnection } from "./move";
import {
	dropPendingLeave,
	moveBetweenConnections,
	moveOutToCloud,
	moveOutToDevice,
	removeDeviceCopyOnceStored,
} from "./move-out";
import { dismissOldFileNotice } from "./old-file-notices";

export type NewBookPlace = Exclude<NewBooksPlace, { kind: "device" }>;

/** Every move of a book's file, manual or after import: one owner, one at a time per book. */
export type Move =
	/** removeDeviceCopy: this device's copy goes once Lesefluss cloud holds the file (D10). */
	| { kind: "to-cloud"; removeDeviceCopy?: boolean }
	| { kind: "to-device" }
	/** Lesefluss cloud's copy goes once the file at the book's place is checked. */
	| { kind: "to-place"; isStored: boolean; isConnectedHere: boolean }
	| { kind: "download-original"; fromStorage: boolean }
	| { kind: "leave"; to: "device" | "cloud"; removeOld: boolean; removeDeviceCopy?: boolean }
	| {
			kind: "to-connection";
			connectionId: string;
			fromStorage: boolean;
			removeOld: boolean;
			/** A folder the user picked; the connection's top folder when absent. */
			folder?: string;
			/** Absent: a file fetched only for the move goes, one that was here stays. */
			keepDeviceCopy?: boolean;
	  }
	/** To the default place after import (LESE-397.5). */
	| { kind: "new-book"; place: NewBookPlace };

export type MoveFailure = {
	/** A move error code (`MOVE_*`, `SOURCE_*`), a refused outcome, or a step that failed. */
	code: string;
	download?: DownloadFailure;
};

export type MoveView =
	| { phase: "busy"; move: Move }
	/** An upload to Lesefluss cloud being stopped. */
	| { phase: "stopping" }
	| { phase: "checking" | "fetching"; move: Move; done: number; total: number }
	| { phase: "storing"; move: Move; progress: MoveProgress }
	| { phase: "failed"; move: Move; failure: MoveFailure };

type Running = { view: MoveView; abort: AbortController };

const FAILED_KEY = (bookId: string) => `lesefluss:new-book-move-failed:${bookId}`;

const running = new Map<string, Running>();
/** A manual move's failure lasts while the app runs; a new book's is kept on the device. */
const failures = new Map<string, Extract<MoveView, { phase: "failed" }>>();
const views = new Map<string, MoveView | null>();
const listeners = new Set<() => void>();
let connectionWrites: Promise<void> = Promise.resolve();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function changed(bookId: string) {
	views.delete(bookId);
	for (const listener of listeners) listener();
}

function isNewBookPlace(value: unknown): value is NewBookPlace {
	const v = value as Partial<{ kind: string; connectionId: unknown; folder: unknown }> | null;
	if (v?.kind === "cloud") return true;
	return (
		v?.kind === "connection" && typeof v.connectionId === "string" && typeof v.folder === "string"
	);
}

function readNewBookFailure(bookId: string): Extract<MoveView, { phase: "failed" }> | null {
	try {
		const raw = localStorage.getItem(FAILED_KEY(bookId));
		if (!raw) return null;
		const value = JSON.parse(raw) as { place?: unknown; code?: unknown };
		if (!isNewBookPlace(value.place) || typeof value.code !== "string") return null;
		const place: NewBookPlace =
			value.place.kind === "cloud"
				? { kind: "cloud" }
				: {
						kind: "connection",
						connectionId: value.place.connectionId,
						folder: value.place.folder,
					};
		return { phase: "failed", move: { kind: "new-book", place }, failure: { code: value.code } };
	} catch {
		return null;
	}
}

function writeNewBookFailure(
	bookId: string,
	failure: { place: NewBookPlace; code: string } | null,
) {
	try {
		if (failure) localStorage.setItem(FAILED_KEY(bookId), JSON.stringify(failure));
		else localStorage.removeItem(FAILED_KEY(bookId));
	} catch {
		// the row then shows no reason; the book is still where it was
	}
}

export function moveView(bookId: string): MoveView | null {
	if (views.has(bookId)) return views.get(bookId) ?? null;
	const view = running.get(bookId)?.view ?? failures.get(bookId) ?? readNewBookFailure(bookId);
	views.set(bookId, view);
	return view;
}

export function useMoveView(bookId: string): MoveView | null {
	return useSyncExternalStore(subscribe, () => moveView(bookId));
}

/** The user dismissed the notice, or took the book elsewhere herself. */
export function dismissMoveFailure(bookId: string): void {
	failures.delete(bookId);
	writeNewBookFailure(bookId, null);
	changed(bookId);
}

/** A deleted book's notices, which would otherwise stay in storage for good. */
export function forgetMoveNotices(bookId: string): void {
	dismissMoveFailure(bookId);
	dismissOldFileNotice(bookId);
}

/** Stops the book's running move, or an upload to Lesefluss cloud that is not stored yet. */
export function cancelMove(bookId: string, sha256: string): void {
	const run = running.get(bookId);
	if (run) {
		if (run.view.phase === "busy" || run.view.phase === "stopping") return;
		// Else the app-closed marker shows as a failure until a queued run gets its turn to end.
		if (run.view.move.kind === "new-book") writeNewBookFailure(bookId, null);
		run.abort.abort();
		running.delete(bookId);
		changed(bookId);
		return;
	}
	const stopping: Running = { view: { phase: "stopping" }, abort: new AbortController() };
	running.set(bookId, stopping);
	changed(bookId);
	dropPendingLeave(bookId);
	// A copy that finished storing meanwhile stays; only an unfinished one is dropped.
	stopBeforeStored(bookId, sha256)
		// The local upload is already forgotten; an unconfirmed reservation lapses on its own.
		.catch(() => {})
		.finally(() => {
			if (running.get(bookId) === stopping) running.delete(bookId);
			changed(bookId);
			refreshCloud();
		});
}

function refreshCloud() {
	void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
	void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
}

class Refused extends Error {}

/** One write at a time: a folder scan must not start a write and read-back per book at once. */
function inConnectionQueue<T>(signal: AbortSignal, write: () => Promise<T>): Promise<T> {
	const queued = connectionWrites.then(() => {
		if (signal.aborted) throw new Error("CANCELLED");
		return write();
	});
	connectionWrites = queued.then(
		() => {},
		() => {},
	);
	return queued;
}

export type NewBookMoveDeps = {
	isSignedIn(): Promise<boolean>;
	isOnline(): Promise<boolean>;
	serverMovesPlaces(): Promise<boolean>;
	pushSync(): Promise<void>;
};

export const newBookDeps: NewBookMoveDeps = {
	async isSignedIn() {
		const { getToken } = await import("../sync/session");
		return (await getToken()) !== null;
	},
	isOnline,
	async serverMovesPlaces() {
		const { getServerMovesPlaces } = await import("../sync/server-place-moves");
		return getServerMovesPlaces();
	},
	async pushSync() {
		const { pushSync } = await import("../sync");
		await pushSync();
	},
};

type Step = {
	signal: AbortSignal;
	show(view: MoveView): void;
};

async function run(book: Book, move: Move, step: Step, deps: NewBookMoveDeps): Promise<void> {
	const { signal, show } = step;
	const storing = (progress: MoveProgress) => show({ phase: "storing", move, progress });
	const fetching = ({ received, total }: { received: number; total: number }) =>
		show({ phase: "fetching", move, done: received, total });
	switch (move.kind) {
		case "to-cloud":
			await startOriginalUpload(book).catch(() => {
				throw new Refused("START_FAILED");
			});
			// biome-ignore lint/style/noNonNullAssertion: a book with its own file carries it.
			if (move.removeDeviceCopy) await removeDeviceCopyOnceStored(book.id, book.sourceSha256!);
			return;
		case "to-device":
			try {
				await forgetOriginalUpload(book.id);
				// biome-ignore lint/style/noNonNullAssertion: a book with its own file carries it.
				await stopSyncingFile(book.sourceSha256!);
			} catch {
				throw new Refused("LEAVE_CLOUD_FAILED");
			}
			return;
		case "to-place": {
			if (!move.isStored) {
				let stopped: "stopped" | "stored";
				try {
					// biome-ignore lint/style/noNonNullAssertion: a book with its own file carries it.
					stopped = await stopBeforeStored(book.id, book.sourceSha256!);
				} catch {
					throw new Refused("CLOUD_CHECK_FAILED");
				} finally {
					refreshCloud();
				}
				if (stopped === "stopped") return;
				if (!move.isConnectedHere) throw new Refused("stored-elsewhere");
			}
			show({ phase: "checking", move, done: 0, total: 0 });
			const outcome = await moveToYourStorage(book.id, {
				signal,
				onBytes: (done, total) => show({ phase: "checking", move, done, total }),
			});
			if (outcome !== "moved") throw new Refused(outcome);
			return;
		}
		case "download-original": {
			show({ phase: "fetching", move, done: 0, total: 0 });
			const outcome = move.fromStorage
				? await keepBookOffline(book, { signal, onProgress: fetching })
				: await downloadOriginalFile(book, {
						signal,
						onBytes: (received, total) => fetching({ received, total }),
					});
			if (outcome !== "attached") throw new Refused(outcome);
			return;
		}
		case "leave": {
			show({ phase: "fetching", move, done: 0, total: 0 });
			const options = { removeOld: move.removeOld, signal, onProgress: fetching };
			if (move.to === "device") await moveOutToDevice(book.id, options);
			else
				await moveOutToCloud(book.id, {
					...options,
					removeDeviceCopy: move.removeDeviceCopy === true,
				});
			return;
		}
		case "to-connection": {
			const { folder, keepDeviceCopy } = move;
			const placing = { ...(folder !== undefined && { folder }), signal };
			if (move.fromStorage) {
				show({ phase: "fetching", move, done: 0, total: 0 });
				const options = {
					removeOld: move.removeOld,
					onProgress: fetching,
					...(keepDeviceCopy !== undefined && { keepDeviceCopy }),
					...placing,
				};
				await inConnectionQueue(signal, () =>
					moveBetweenConnections(book.id, move.connectionId, options, storing),
				);
				return;
			}
			const fetched = await fetchFromCloud(book, signal, fetching);
			storing({ step: "writing", done: 0, total: 0 });
			await inConnectionQueue(signal, () =>
				moveToConnection(book.id, move.connectionId, {
					keepDeviceCopy: keepDeviceCopy ?? !fetched,
					onProgress: storing,
					...placing,
				}),
			);
			return;
		}
		case "new-book": {
			const { place } = move;
			if (place.kind === "cloud") {
				if (!(await deps.isSignedIn())) throw new Refused("SIGNED_OUT");
				// The server takes a file only for a book it knows.
				await deps.pushSync().catch(() => {});
				const current = await getBook(book.id);
				if (!current) throw new Refused("MOVE_GONE");
				await startOriginalUpload(current);
				return;
			}
			storing({ step: "writing", done: 0, total: 0 });
			// Left behind only when the app dies mid-move; the row then offers Try again.
			writeNewBookFailure(book.id, { place, code: "INTERRUPTED" });
			await inConnectionQueue(signal, async () => {
				if (!(await deps.isSignedIn())) throw new Refused("SIGNED_OUT");
				if (!(await deps.isOnline())) throw new Refused("OFFLINE");
				if (!(await deps.serverMovesPlaces())) throw new Refused("NOT_YET");
				await deps.pushSync().catch(() => {});
				await moveToConnection(book.id, place.connectionId, {
					keepDeviceCopy: true,
					folder: place.folder,
					signal,
					onProgress: storing,
				});
			});
			return;
		}
	}
}

/** Downloads Lesefluss cloud's copy when this device lacks the file; true when it did. */
async function fetchFromCloud(
	book: Book,
	signal: AbortSignal,
	fetching: (progress: { received: number; total: number }) => void,
): Promise<boolean> {
	if (book.filePath) return false;
	fetching({ received: 0, total: 0 });
	const outcome = await downloadOriginalFile(book, {
		signal,
		onBytes: (received, total) => fetching({ received, total }),
	});
	if (outcome !== "attached") throw new Refused(outcome);
	return true;
}

function failureOf(err: unknown): MoveFailure {
	if (err instanceof DownloadStop) return { code: "DOWNLOAD_STOPPED", download: err.failure };
	const code = err instanceof Error ? err.message : "";
	return { code: code || "MOVE_WRITE_FAILED" };
}

/**
 * Starts a move of the book's file and follows it to its end; a book already
 * moving is left alone. The move goes on when the row that started it closes.
 */
export async function startMove(
	book: Book,
	move: Move,
	deps: NewBookMoveDeps = newBookDeps,
): Promise<void> {
	if (running.has(book.id)) return;
	const abort = new AbortController();
	const entry: Running = { view: { phase: "busy", move }, abort };
	running.set(book.id, entry);
	failures.delete(book.id);
	writeNewBookFailure(book.id, null);
	dismissOldFileNotice(book.id);
	changed(book.id);
	const isCurrent = () => running.get(book.id) === entry && !abort.signal.aborted;
	const show = (view: MoveView) => {
		if (!isCurrent()) return;
		entry.view = view;
		changed(book.id);
	};
	let failure: MoveFailure | null = null;
	try {
		await run(book, move, { signal: abort.signal, show }, deps);
	} catch (err) {
		if (!(err instanceof Refused)) log.warn("files", `moving ${book.id} stopped:`, err);
		if (!abort.signal.aborted && failureOf(err).code !== "CANCELLED") failure = failureOf(err);
	}
	const newerRun = running.has(book.id) && running.get(book.id) !== entry;
	if (move.kind === "new-book" && !newerRun)
		writeNewBookFailure(book.id, failure ? { place: move.place, code: failure.code } : null);
	// The move wrote the book's row and the cloud's list behind React Query's back.
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: bookKeys.all }),
		queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles }),
	]).catch(() => {});
	void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
	if (running.get(book.id) === entry) running.delete(book.id);
	if (failure && move.kind !== "new-book" && !abort.signal.aborted)
		failures.set(book.id, { phase: "failed", move, failure });
	changed(book.id);
}

export function _resetMovesForTests(): void {
	running.clear();
	failures.clear();
	views.clear();
	connectionWrites = Promise.resolve();
}
