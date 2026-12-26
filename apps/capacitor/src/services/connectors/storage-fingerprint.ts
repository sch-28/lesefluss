import { bookKeys, socialKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import { setPageBookFingerprint } from "../db/queries/page-books";
import { pageCountOf } from "../page-books";
import { queryClient } from "../query-client";
import { pushSync } from "../sync";
import { fingerprintRemoteFile } from "./remote-file";
import { stageStreamedFile, storageSourceFor } from "./storage-import";
import { hasStoragePlace, knownFormatOf, storageFileOf } from "./streamed-book";

/** One book's fingerprint run from the user's storage, as long as the app runs. */
export type FingerprintRun =
	| { kind: "running"; read: number; total: number | null }
	| { kind: "failed"; code: string }
	| { kind: "done"; sha256: string };

const runs = new Map<string, FingerprintRun>();
const inFlight = new Map<string, Promise<string>>();
const listeners = new Set<() => void>();
let version = 0;

const set = (bookId: string, run: FingerprintRun) => {
	runs.set(bookId, run);
	version++;
	for (const listener of listeners) listener();
};

export const fingerprintRunOf = (bookId: string): FingerprintRun | undefined => runs.get(bookId);
export const fingerprintRunsVersion = () => version;
export function subscribeFingerprintRuns(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function _resetFingerprintRunsForTests(): void {
	runs.clear();
	inFlight.clear();
	reads.clear();
	version++;
}

/**
 * The fingerprint of an own book in the user's storage, read whole from there
 * in ranged parts into a running sha256 (the file is kept nowhere) and saved
 * on the book as a full read in the reader saves it, then pushed: the server
 * matches friends' copies by it. A run for a book already under way is
 * joined; it finishes even when nobody waits for it any more.
 */
export function fingerprintStorageBook(bookId: string): Promise<string> {
	const running = inFlight.get(bookId);
	if (running) return running;
	set(bookId, { kind: "running", read: 0, total: null });
	const run = (async () => {
		const sha256 = await readStorageFingerprint(bookId, {
			onBytes: (read, total) => set(bookId, { kind: "running", read, total }),
		});
		try {
			await pushSync();
		} catch {
			throw new Error("FINGERPRINT_NOT_SENT");
		}
		// Only now: a book that shows its fingerprint before the server has it would hide a failed send.
		void queryClient.invalidateQueries({ queryKey: bookKeys.all });
		// Reading a list together matches both readers' books by it on the server.
		void queryClient.invalidateQueries({ queryKey: socialKeys.collectionReadAll });
		return sha256;
	})();
	inFlight.set(bookId, run);
	run.then(
		(sha256) => set(bookId, { kind: "done", sha256 }),
		(err: unknown) =>
			set(bookId, { kind: "failed", code: err instanceof Error ? err.message : "FAILED" }),
	);
	void run
		.catch(() => {})
		.finally(() => {
			inFlight.delete(bookId);
		});
	return run;
}

const reads = new Map<string, Promise<string>>();

type ReadOptions = {
	onBytes?: (read: number, total: number | null) => void;
	/** Stops this caller's read with `CANCELLED`; a caller that joined it reads anew. */
	signal?: AbortSignal;
};

/** A joined read goes on for its other callers; this one stops waiting on it. */
function untilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const cancel = () => reject(new Error("CANCELLED"));
		if (signal.aborted) return cancel();
		signal.addEventListener("abort", cancel, { once: true });
		read.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
	});
}

/**
 * The book's fingerprint, read from the user's storage when it has none yet,
 * and saved on the book but not synced. A read of the same book under way is joined.
 */
export function readStorageFingerprint(bookId: string, options: ReadOptions = {}): Promise<string> {
	const running = reads.get(bookId);
	if (running) {
		const joined = running.catch((err: unknown) => {
			if (err instanceof Error && err.message === "CANCELLED" && !options.signal?.aborted)
				return readStorageFingerprint(bookId, options);
			throw err;
		});
		return options.signal ? untilAborted(joined, options.signal) : joined;
	}
	let read: Promise<string> | undefined;
	read = (async () => {
		try {
			return (
				(await getBook(bookId))?.sourceSha256 ||
				(await readFingerprint(bookId, options.onBytes, options.signal))
			);
		} finally {
			// Before the read settles, so a joiner that reads anew starts its own.
			if (reads.get(bookId) === read) reads.delete(bookId);
		}
	})();
	reads.set(bookId, read);
	return read;
}

async function readFingerprint(
	bookId: string,
	onBytes?: (read: number, total: number | null) => void,
	signal?: AbortSignal,
): Promise<string> {
	const book = await getBook(bookId);
	if (!book || !hasStoragePlace(book) || book.isCopy) throw new Error("SOURCE_NOT_FOUND");
	const source = await storageSourceFor(book.sourceConnectorId ?? "");
	const file = storageFileOf(source, book);
	// The streamed reader keeps a fingerprint only from a file whose format and
	// page count are the book's; a replaced file at the same path is another book.
	const staged = await stageStreamedFile(source, file, { signal });
	if (staged?.payload.pageCount !== pageCountOf(book)) throw new Error("FINGERPRINT_OTHER_FILE");
	const { sha256, format } = await fingerprintRemoteFile(source, file, { onBytes, signal });
	const known = knownFormatOf(book);
	if (known !== null && known !== format) throw new Error("FINGERPRINT_OTHER_FILE");
	await setPageBookFingerprint(bookId, sha256);
	// A fingerprint that landed meanwhile (a full read in the reader) stays the book's.
	return (await getBook(bookId))?.sourceSha256 || sha256;
}
