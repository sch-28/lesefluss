import { log } from "../../utils/log";
import { stopKeepingOffline } from "../connectors/streamed-book";
import { syncKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import { queryClient } from "../query-client";
import { forgetOriginalUpload } from "../sync/original-upload";
import { stopSyncingFile } from "../sync/synced-files";

/**
 * A moved book's old copies, still to go: Lesefluss cloud's always, this
 * device's when the user did not keep it. Kept on this device until removed,
 * so a move whose push failed frees them after a later sync.
 */
export type PendingRemoval = {
	bookId: string;
	connectionId: string;
	sha256: string;
	device: boolean;
};

const KEY = "lesefluss:pending-removals";
const MAX_ENTRIES = 500;

function isRemoval(value: unknown): value is PendingRemoval {
	const v = value as PendingRemoval | null;
	return (
		!!v &&
		typeof v.bookId === "string" &&
		typeof v.connectionId === "string" &&
		typeof v.sha256 === "string" &&
		typeof v.device === "boolean"
	);
}

export function pendingRemovals(): PendingRemoval[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter(isRemoval) : [];
	} catch {
		return [];
	}
}

function save(entries: PendingRemoval[]): void {
	try {
		if (entries.length === 0) localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
	} catch {
		// Without storage the old copy stays, which loses nothing.
	}
}

export function addPendingRemoval(entry: PendingRemoval): void {
	save([...pendingRemovals().filter((e) => e.bookId !== entry.bookId), entry]);
}

let running: Promise<void> | null = null;

/**
 * Call after a push succeeded, with each book it carried and the connection it
 * carried it at: only a push that carried the new place lets the old go, so
 * other devices find it first. A push already under way at the move does not.
 */
export function runPendingRemovals(pushed: ReadonlyMap<string, string | null>): Promise<void> {
	const run = (running ?? Promise.resolve()).catch(() => {}).then(() => removeAll(pushed));
	const settled = run.finally(() => {
		if (running === settled) running = null;
	});
	running = settled;
	return settled;
}

async function removeAll(pushed: ReadonlyMap<string, string | null>): Promise<void> {
	const due = pendingRemovals().filter((entry) => pushed.get(entry.bookId) === entry.connectionId);
	for (const entry of due) {
		try {
			const book = await getBook(entry.bookId);
			// Moved again or gone meanwhile: what this entry would free may be the book's place now.
			if (book && !book.deleted && book.sourceConnectorId === entry.connectionId) {
				await forgetOriginalUpload(entry.bookId);
				await stopSyncingFile(entry.sha256);
				if (entry.device) await stopKeepingOffline(entry.bookId);
			}
			save(pendingRemovals().filter((e) => e.bookId !== entry.bookId || e.sha256 !== entry.sha256));
		} catch (err) {
			log.warn("files", `old copy of ${entry.bookId} stays for the next sync:`, err);
		}
	}
	if (due.length > 0) {
		void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
		void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
	}
}
