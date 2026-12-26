import { log } from "../../utils/log";
import { ConnectorHttpError } from "../connectors/connector-http";
import { connectorWrite } from "../connectors/connector-write";
import { loadConnectorConfig } from "../connectors/secrets";
import { stopKeepingOffline } from "../connectors/streamed-book";
import { syncKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import { getBook, getBookIdsBySource } from "../db/queries/books";
import { queryClient } from "../query-client";
import { forgetOriginalUpload } from "../sync/original-upload";
import { getUserEmail } from "../sync/session";
import { getSyncedFiles, stopSyncingFile } from "../sync/synced-files";
import { keepOldFileNotice } from "./old-file-notices";

/** A file in one of the user's connections. */
export type StoredObject = { connectionId: string; key: string };

/**
 * A moved book's old copies, still to go: Lesefluss cloud's unless the book
 * moved there, this device's when the user did not keep it, the old
 * connection's file when the user ticked it. Kept on this device until
 * removed, so a move whose push failed frees them after a later sync.
 */
export type PendingRemoval = {
	bookId: string;
	/** The place a push must carry first; null when the book is in Lesefluss cloud or left the user's storage. */
	connectionId: string | null;
	sha256: string;
	device: boolean;
	/** Absent counts as true: entries written before LESE-397.4 always freed it. */
	cloud?: boolean;
	oldFile?: StoredObject;
	/** The account signed in when it was queued; absent when none was. Only that account runs it. */
	account?: string;
	/** A run it was due in failed: every later run tries it again, without waiting for a push. */
	retry?: boolean;
};

function isStoredObject(value: unknown): value is StoredObject {
	const v = value as StoredObject | null;
	return !!v && typeof v.connectionId === "string" && typeof v.key === "string";
}

const KEY = "lesefluss:pending-removals";
const MAX_ENTRIES = 500;

function isRemoval(value: unknown): value is PendingRemoval {
	const v = value as PendingRemoval | null;
	return (
		!!v &&
		typeof v.bookId === "string" &&
		(typeof v.connectionId === "string" || v.connectionId === null) &&
		typeof v.sha256 === "string" &&
		typeof v.device === "boolean" &&
		(v.cloud === undefined || typeof v.cloud === "boolean") &&
		(v.oldFile === undefined || isStoredObject(v.oldFile)) &&
		(v.account === undefined || typeof v.account === "string") &&
		(v.retry === undefined || typeof v.retry === "boolean")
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

/**
 * The account a queued entry belongs to, so another account signed in on
 * this device later never frees its copies (its cloud may hold the same file).
 */
export async function queuingAccount(): Promise<{ account?: string }> {
	const account = await getUserEmail().catch(() => null);
	return account ? { account } : {};
}

/**
 * The account a run belongs to, null when it can't be read: then nothing runs,
 * as entries queued signed out would otherwise run under a token.
 */
export async function runningAccount(): Promise<string | undefined | null> {
	try {
		return (await getUserEmail()) ?? undefined;
	} catch {
		return null;
	}
}

export async function addPendingRemoval(
	entry: Omit<PendingRemoval, "account" | "retry">,
	owner?: { account?: string },
): Promise<void> {
	const owned: PendingRemoval = { ...entry, ...(owner ?? (await queuingAccount())) };
	save([...pendingRemovals().filter((e) => e.bookId !== owned.bookId), owned]);
}

let running: Promise<void> | null = null;

/**
 * Call after a push succeeded, with each book whose place it carried with its
 * revision, and the connection it carried (null for a cleared place): only a
 * push that carried the new place lets the old go, so other devices find it
 * first. A push already under way at the move does not. A move into the
 * cloud calls it once the upload is stored, with no push: its place is unchanged.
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
	const account = await runningAccount();
	if (account === null) return;
	const due = pendingRemovals().filter(
		(entry) =>
			entry.account === account &&
			(entry.retry ||
				onlyFreesDevice(entry) ||
				(pushed.has(entry.bookId) && pushed.get(entry.bookId) === entry.connectionId)),
	);
	for (const entry of due) {
		// Another account signed in meanwhile: the rest wait for their own.
		if ((await runningAccount()) !== account) break;
		try {
			const book = await getBook(entry.bookId);
			// Moved again or gone meanwhile: what this entry would free may be the book's place now.
			if (book && !book.deleted && (book.sourceConnectorId ?? null) === entry.connectionId) {
				if (entry.cloud !== false) {
					await forgetOriginalUpload(entry.bookId);
					await stopSyncingFile(entry.sha256);
				}
				if (entry.device && entry.connectionId === null) {
					// Asked again now: the cloud copy may have gone since the move saw it stored.
					if (await cloudHoldsNow(entry.sha256))
						await stopKeepingOffline(entry.bookId, { heldByCloud: true });
				} else if (entry.device) await stopKeepingOffline(entry.bookId);
				if (entry.oldFile) await removeOldFile(entry.bookId, entry.oldFile);
			}
			// Only this entry: a move of the same book meanwhile wrote its own, still to come.
			const done = JSON.stringify(entry);
			save(pendingRemovals().filter((e) => JSON.stringify(e) !== done));
		} catch (err) {
			log.warn("files", `old copy of ${entry.bookId} stays for the next sync:`, err);
			const failed = JSON.stringify(entry);
			save(
				pendingRemovals().map((e) => (JSON.stringify(e) === failed ? { ...e, retry: true } : e)),
			);
		}
	}
	if (due.length > 0) {
		void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
		void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
	}
}

/**
 * A move into Lesefluss cloud leaves no place for a push to carry: its device
 * copy is due on every run, guarded by the cloud holding the file then.
 */
const onlyFreesDevice = (entry: PendingRemoval) =>
	entry.device && entry.connectionId === null && entry.cloud === false && !entry.oldFile;

async function cloudHoldsNow(sha256: string): Promise<boolean> {
	const { files } = await getSyncedFiles();
	return files.some((file) => file.sha256 === sha256);
}

const succeeded = (status: number) => (status >= 200 && status <= 299) || status === 404;

/**
 * The file the book left, removed as the user asked. It stays while another
 * book of hers is still read from it; any refusal or failure keeps it and
 * tells her so on the book, never retried behind her back.
 */
async function removeOldFile(bookId: string, old: StoredObject): Promise<void> {
	const use = await stillReadFrom(old);
	if (use === "in-use") return;
	const reason = use === "unknown" ? "failed" : await deleteObject(old);
	if (reason) keepOldFileNotice({ bookId, ...old, reason });
}

async function deleteObject(old: StoredObject): Promise<"refused" | "failed" | null> {
	try {
		const answer = await connectorWrite(
			old.connectionId,
			{ op: "deleteObject", key: old.key },
			null,
		);
		if (succeeded(answer.status)) return null;
		return answer.status === 403 ? "refused" : "failed";
	} catch (err) {
		return err instanceof ConnectorHttpError && err.kind === "refused" ? "refused" : "failed";
	}
}

const bucketOf = async (connectionId: string): Promise<string | null> => {
	const config = await loadConnectorConfig(connectionId).catch(() => null);
	return config?.kind === "s3" ? config.bucket : null;
};

/**
 * Two connections may name the same bucket, so the key counts as read from
 * wherever any book's place is that key in a bucket of that name: the moved
 * book's new place among them. Matching the name alone, whatever the
 * endpoint, errs on keeping the file.
 */
async function stillReadFrom(old: StoredObject): Promise<"in-use" | "free" | "unknown"> {
	const bucket = await bucketOf(old.connectionId);
	if (!bucket) return "unknown";
	for (const connection of await queries.getConnectors()) {
		if (connection.kind !== "s3" || !(await getBookIdsBySource(connection.id)).has(old.key))
			continue;
		const other: string | null =
			connection.id === old.connectionId ? bucket : await bucketOf(connection.id);
		if (other === null || other === bucket) return "in-use";
	}
	return "free";
}
