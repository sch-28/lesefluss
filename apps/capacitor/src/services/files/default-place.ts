import { useSyncExternalStore } from "react";
import { log } from "../../utils/log";
import { hasOwnFile } from "../connectors/file-location";
import { canStoreBooks, type WriteAccess, writeAccess } from "../connectors/write-access";
import { getBook } from "../db/queries/books";
import { isPageBook } from "../page-books";
import type { MoveProgress } from "./move";

/** Where a book imported from a file on this device goes; kept on this device only (LESE-397.5). */
export type NewBooksPlace =
	| { kind: "device" }
	| { kind: "cloud" }
	/** `folder` is a location the storage browser listed: a key prefix under the connection's root. */
	| { kind: "connection"; connectionId: string; folder: string };

const PLACE_KEY = "lesefluss:new-books-place";
const FAILED_KEY = (bookId: string) => `lesefluss:new-book-move-failed:${bookId}`;
const DEVICE: NewBooksPlace = { kind: "device" };

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function notify() {
	for (const listener of listeners) listener();
}

function parsePlace(raw: string | null): NewBooksPlace {
	if (!raw) return DEVICE;
	try {
		const value = JSON.parse(raw) as Partial<{
			kind: string;
			connectionId: unknown;
			folder: unknown;
		}>;
		if (value.kind === "cloud") return { kind: "cloud" };
		if (
			value.kind === "connection" &&
			typeof value.connectionId === "string" &&
			typeof value.folder === "string"
		)
			return { kind: "connection", connectionId: value.connectionId, folder: value.folder };
	} catch {
		// an unreadable entry is no choice
	}
	return DEVICE;
}

let cachedRaw: string | null | undefined;
let cachedPlace: NewBooksPlace = DEVICE;

/** The stored choice, before `effectivePlace` checks it still holds. */
export function newBooksPlace(): NewBooksPlace {
	let raw: string | null = null;
	try {
		raw = localStorage.getItem(PLACE_KEY);
	} catch {
		return DEVICE;
	}
	// One object per stored value, so useSyncExternalStore sees no change between renders.
	if (raw !== cachedRaw) {
		cachedRaw = raw;
		cachedPlace = parsePlace(raw);
	}
	return cachedPlace;
}

export function setNewBooksPlace(place: NewBooksPlace): void {
	try {
		if (place.kind === "device") localStorage.removeItem(PLACE_KEY);
		else localStorage.setItem(PLACE_KEY, JSON.stringify(place));
	} catch {
		// without storage the choice can't be kept: new books stay on this device
	}
	notify();
}

export function useNewBooksPlace(): NewBooksPlace {
	return useSyncExternalStore(subscribe, newBooksPlace);
}

type PlaceConnection = {
	id: string;
	kind: string;
	sharedBy: string | null;
	connectedHere: boolean;
};

/**
 * The place new books go now: a connection that is gone, read only or no longer
 * set up here, or Lesefluss cloud while signed out, falls back to this device.
 */
export function effectivePlace(
	place: NewBooksPlace,
	{
		connections,
		isSignedIn,
		accessOf = writeAccess.of,
	}: {
		connections: readonly PlaceConnection[];
		isSignedIn: boolean;
		accessOf?: (connectionId: string) => WriteAccess;
	},
): NewBooksPlace {
	if (place.kind === "cloud") return isSignedIn ? place : DEVICE;
	if (place.kind === "connection") {
		const connection = connections.find((c) => c.id === place.connectionId);
		if (!isSignedIn || !connection || !canStoreBooks(connection, accessOf(connection.id)))
			return DEVICE;
	}
	return place;
}

/** A move after import that stopped: the book stays on this device, and its row says why. */
export type NewBookMoveFailure = {
	place: Exclude<NewBooksPlace, { kind: "device" }>;
	/** A move error code (`MOVE_*`, `SOURCE_*`), or OFFLINE, SIGNED_OUT, NOT_YET. */
	code: string;
};

export type NewBookMoveView =
	| { kind: "storing"; connectionId: string; progress: MoveProgress }
	| { kind: "failed"; failure: NewBookMoveFailure };

const running = new Map<
	string,
	{ connectionId: string; progress: MoveProgress; abort: AbortController }
>();
const views = new Map<string, NewBookMoveView | null>();
let connectionMoves: Promise<void> = Promise.resolve();

function readFailure(bookId: string): NewBookMoveFailure | null {
	try {
		const raw = localStorage.getItem(FAILED_KEY(bookId));
		if (!raw) return null;
		const value = JSON.parse(raw) as Partial<NewBookMoveFailure>;
		const place = parsePlace(JSON.stringify(value.place ?? null));
		if (place.kind === "device" || typeof value.code !== "string") return null;
		return { place, code: value.code };
	} catch {
		return null;
	}
}

function writeFailure(bookId: string, failure: NewBookMoveFailure | null): void {
	try {
		if (failure) localStorage.setItem(FAILED_KEY(bookId), JSON.stringify(failure));
		else localStorage.removeItem(FAILED_KEY(bookId));
	} catch {
		// the row then shows no reason; the book is still on this device
	}
	views.delete(bookId);
	notify();
}

export function newBookMoveView(bookId: string): NewBookMoveView | null {
	if (views.has(bookId)) return views.get(bookId) ?? null;
	const run = running.get(bookId);
	const failure = run ? null : readFailure(bookId);
	const view: NewBookMoveView | null = run
		? { kind: "storing", connectionId: run.connectionId, progress: run.progress }
		: failure
			? { kind: "failed", failure }
			: null;
	views.set(bookId, view);
	return view;
}

export function useNewBookMoveView(bookId: string): NewBookMoveView | null {
	return useSyncExternalStore(subscribe, () => newBookMoveView(bookId));
}

/** The user took the book elsewhere herself, or dismissed the notice: the failure is forgotten. */
export function dismissNewBookMove(bookId: string): void {
	writeFailure(bookId, null);
}

export function cancelNewBookMove(bookId: string): void {
	running.get(bookId)?.abort.abort();
}

export type PlaceDeps = {
	isSignedIn(): Promise<boolean>;
	isOnline(): Promise<boolean>;
	listConnections(): Promise<readonly PlaceConnection[]>;
	serverMovesPlaces(): Promise<boolean>;
	pushSync(): Promise<void>;
	toCloud(bookId: string): Promise<void>;
	queueTextOriginal(bookId: string): Promise<void>;
	toConnection(
		bookId: string,
		connectionId: string,
		options: { folder: string; signal: AbortSignal; onProgress: (p: MoveProgress) => void },
	): Promise<unknown>;
	invalidateBooks(): void;
};

const defaultDeps: PlaceDeps = {
	async isSignedIn() {
		const { getToken } = await import("../sync/session");
		return (await getToken()) !== null;
	},
	async isOnline() {
		const { isOnline } = await import("../sync/original-upload");
		return isOnline();
	},
	async listConnections() {
		const { getSettings } = await import("../db/queries/settings");
		if (!(await getSettings()).useOwnStorage) return [];
		const { listConnections } = await import("../connectors/connections");
		return listConnections();
	},
	async serverMovesPlaces() {
		const { getServerMovesPlaces } = await import("../sync/server-place-moves");
		return getServerMovesPlaces();
	},
	async pushSync() {
		const { pushSync } = await import("../sync");
		await pushSync();
	},
	async toCloud(bookId) {
		const book = await getBook(bookId);
		if (!book) throw new Error("MOVE_GONE");
		const { startOriginalUpload } = await import("../sync/original-upload");
		await startOriginalUpload(book);
	},
	async queueTextOriginal(bookId) {
		const { queueTextOriginalUpload } = await import("../sync/original-upload");
		await queueTextOriginalUpload(bookId);
	},
	async toConnection(bookId, connectionId, options) {
		const { moveToConnection } = await import("./move");
		return moveToConnection(bookId, connectionId, { keepDeviceCopy: true, ...options });
	},
	invalidateBooks() {
		void import("../query-client")
			.then(async ({ queryClient }) => {
				const { bookKeys } = await import("../db/hooks/query-keys");
				await queryClient.invalidateQueries({ queryKey: bookKeys.all });
			})
			.catch(() => {});
	},
};

/**
 * After a book imported from a file on this device is committed: its file
 * goes to the default place. This device keeps today's behaviour, where a text
 * book's original also goes to Lesefluss cloud as the lower tier (397.6).
 */
export async function placeNewImport(bookId: string, deps: PlaceDeps = defaultDeps): Promise<void> {
	const book = await getBook(bookId);
	if (!book || !hasOwnFile(book) || !book.filePath) return;
	const chosen = newBooksPlace();
	const place =
		chosen.kind === "device"
			? chosen
			: effectivePlace(chosen, {
					connections: await deps.listConnections(),
					isSignedIn: await deps.isSignedIn(),
				});
	if (place.kind === "device") {
		if (!isPageBook(book)) await deps.queueTextOriginal(bookId);
		return;
	}
	await moveNewBook(bookId, place, deps);
}

/** Also the row's Try again: a stop records why, so the book's row can say it. */
export async function moveNewBook(
	bookId: string,
	place: NewBookMoveFailure["place"],
	deps: PlaceDeps = defaultDeps,
): Promise<void> {
	if (running.has(bookId)) return;
	writeFailure(bookId, null);
	const fail = (code: string) => writeFailure(bookId, { place, code });
	if (place.kind === "cloud") {
		if (!(await deps.isSignedIn())) return fail("SIGNED_OUT");
		// The server takes a file only for a book it knows.
		await deps.pushSync().catch(() => {});
		try {
			await deps.toCloud(bookId);
		} catch (err) {
			log.warn("files", "moving a new book to Lesefluss cloud failed:", err);
			fail(err instanceof Error ? err.message : "MOVE_REFUSED");
		}
		return;
	}
	const abort = new AbortController();
	const run = {
		connectionId: place.connectionId,
		progress: { step: "writing", done: 0, total: 0 } as MoveProgress,
		abort,
	};
	running.set(bookId, run);
	// Left behind only when the app dies mid-move; the row then offers Try again.
	writeFailure(bookId, { place, code: "INTERRUPTED" });
	const move = async () => {
		if (abort.signal.aborted) throw new Error("CANCELLED");
		if (!(await deps.isSignedIn())) throw new Error("SIGNED_OUT");
		if (!(await deps.isOnline())) throw new Error("OFFLINE");
		if (!(await deps.serverMovesPlaces())) throw new Error("NOT_YET");
		await deps.pushSync().catch(() => {});
		await deps.toConnection(bookId, place.connectionId, {
			folder: place.folder,
			signal: abort.signal,
			onProgress: (progress) => {
				run.progress = progress;
				views.delete(bookId);
				notify();
			},
		});
	};
	// One at a time: a folder scan must not start a write and read-back per book at once.
	const queued = connectionMoves.then(move);
	connectionMoves = queued.catch(() => {});
	try {
		await queued;
		running.delete(bookId);
		deps.invalidateBooks();
		writeFailure(bookId, null);
	} catch (err) {
		running.delete(bookId);
		const code = err instanceof Error ? err.message : "";
		if (code === "CANCELLED" || abort.signal.aborted) writeFailure(bookId, null);
		else fail(code || "MOVE_WRITE_FAILED");
	}
}

export function _resetNewBookMovesForTests(): void {
	running.clear();
	views.clear();
	connectionMoves = Promise.resolve();
	cachedRaw = undefined;
}
