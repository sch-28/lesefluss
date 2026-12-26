import { useSyncExternalStore } from "react";
import { hasOwnFile } from "../connectors/file-location";
import { canStoreBooks, type WriteAccess, writeAccess } from "../connectors/write-access";
import { getBook } from "../db/queries/books";
import { isPageBook } from "../page-books";
import { queueTextOriginalUpload } from "../sync/original-upload";
import { type NewBookMoveDeps, newBookDeps, startMove } from "./moves";

/** Where a book imported from a file on this device goes; kept on this device only (LESE-397.5). */
export type NewBooksPlace =
	| { kind: "device" }
	| { kind: "cloud" }
	/** `folder` is a location the storage browser listed: a key prefix under the connection's root. */
	| { kind: "connection"; connectionId: string; folder: string };

const PLACE_KEY = "lesefluss:new-books-place";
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

/** The folder a place sheet starts at in a connection: the one new books go to there, else its top folder (L-6). */
export function startFolderIn(place: NewBooksPlace, connectionId: string): string {
	return place.kind === "connection" && place.connectionId === connectionId ? place.folder : "";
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

export type PlaceDeps = NewBookMoveDeps & {
	listConnections(): Promise<readonly PlaceConnection[]>;
	queueTextOriginal(bookId: string): Promise<void>;
};

const defaultDeps: PlaceDeps = {
	...newBookDeps,
	async listConnections() {
		const { getSettings } = await import("../db/queries/settings");
		if (!(await getSettings()).useOwnStorage) return [];
		const { listConnections } = await import("../connectors/connections");
		return listConnections();
	},
	queueTextOriginal: queueTextOriginalUpload,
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
	await startMove(book, { kind: "new-book", place }, deps);
}
