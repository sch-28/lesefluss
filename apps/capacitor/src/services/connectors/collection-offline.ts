import {
	runSequential,
	type SequentialProgress,
	type SequentialResult,
} from "../batch/run-sequential";
import type { AttachOutcome } from "../book-import/page-book-link";
import { assertCanStore } from "../book-import/sources/plan-import";
import type { Book } from "../db/schema";
import { platformBackend } from "../originals";
import { freeBytes } from "../originals/stream";
import { storageSourceFor } from "./storage-import";
import type { StorageSource } from "./storage-source";
import {
	hasStoragePlace,
	keepBookOffline,
	type StreamBlock,
	stopKeepingOffline,
	storageFileOf,
	storageReachOf,
	streamBlockOf,
} from "./streamed-book";

/** Keep offline found the storage's file is no longer this book, or the book left the library. */
export class KeepRefused extends Error {
	constructor(readonly outcome: Exclude<AttachOutcome, "attached">) {
		super(`KEEP_${outcome.toUpperCase()}`);
	}
}

type Connections = readonly { id: string; connectedHere: boolean }[] | undefined;

/** A collection's books in the user's storage whose connection is set up here: read from the storage, or kept on this device. */
export function collectionOfflineSplit(
	books: readonly Book[],
	connections: Connections,
): { streamed: Book[]; kept: Book[] } {
	const reachable = books.filter(
		(book) => hasStoragePlace(book) && storageReachOf(book, connections) === "here",
	);
	return {
		streamed: reachable.filter((book) => !book.filePath),
		kept: reachable.filter((book) => !!book.filePath),
	};
}

/** What the books' files weigh in all; `isPartial` when the storage could not size one, so the total is a floor. */
export type StorageTotal = { bytes: number; isPartial: boolean };

export type CollectionOfflineOptions = {
	signal?: AbortSignal;
	onProgress?: (progress: SequentialProgress) => void;
	describeError: (err: unknown) => string;
	/** Called with the total before the first download; false starts none. */
	confirmSize?: (total: StorageTotal) => Promise<boolean>;
};

/** What the storage says the books' files weigh. A file it cannot size counts as nothing in `bytes`: its own download checks it and lists it when it fails. */
export async function storageBytesOf(
	books: readonly Book[],
	signal?: AbortSignal,
): Promise<StorageTotal> {
	const sources = new Map<string, Promise<StorageSource>>();
	let bytes = 0;
	let isPartial = false;
	for (const book of books) {
		if (signal?.aborted) throw new Error("CANCELLED");
		const connectorId = book.sourceConnectorId ?? "";
		const source = sources.get(connectorId) ?? storageSourceFor(connectorId);
		sources.set(connectorId, source);
		const size = await source.then((s) => s.sizeOf(storageFileOf(s, book))).catch(() => null);
		if (size == null) isPartial = true;
		else bytes += size;
	}
	return { bytes, isPartial };
}

/**
 * Download all: Keep offline for each book, one after another. The free space
 * is checked for all of them before the first download (`STORAGE_FULL`), then
 * `confirmSize` sees the total;
 * one book failing never stops the rest. A cancel stops after the book in
 * flight, whose interrupted download is not a failure.
 */
export async function keepCollectionOffline(
	books: readonly Book[],
	{ signal, onProgress, describeError, confirmSize }: CollectionOfflineOptions,
): Promise<SequentialResult<Book>> {
	const needed = await storageBytesOf(books, signal);
	assertCanStore(needed.bytes, { hasStore: !!platformBackend(), freeBytes: await freeBytes() });
	if (confirmSize && !(await confirmSize(needed)))
		return { succeeded: 0, failures: [], cancelled: true };
	let interrupted: Book | null = null;
	const result = await runSequential({
		items: books,
		label: (book) => book.title,
		describeError,
		onProgress,
		isCancelled: () => !!signal?.aborted,
		run: async (book) => {
			try {
				const outcome = await keepBookOffline(book, { signal });
				if (outcome !== "attached") throw new KeepRefused(outcome);
			} catch (err) {
				if (signal?.aborted) interrupted = book;
				throw err;
			}
		},
	});
	if (!signal?.aborted) return result;
	return {
		succeeded: result.succeeded,
		failures: result.failures.filter((failure) => failure.item !== interrupted),
		cancelled: true,
	};
}

/** A kept book Stream all left on this device, and why. */
export type StayedBook = { item: Book; why: StreamBlock };

export type StreamAllResult = SequentialResult<Book> & { stayed: StayedBook[] };

/** The storage could not be asked whether a kept book streams, so its file stays. */
export const STREAM_CHECK_FAILED = "STREAM_CHECK_FAILED";

export class StreamCheckFailed extends Error {
	/** The storage's error code, e.g. SOURCE_NOT_FOUND; empty when it gave none. */
	readonly why: string;
	constructor(cause: unknown) {
		super(STREAM_CHECK_FAILED);
		this.why = cause instanceof Error ? cause.message : "";
	}
}

/**
 * Stream all: every kept book that can be read from the storage again forgets
 * its file on this device. One that can't (a CBR, a file past the stream cap,
 * a storage without ranges) stays kept and is listed in `stayed`.
 */
export async function streamCollectionAgain(
	books: readonly Book[],
	{ onProgress, describeError }: Omit<CollectionOfflineOptions, "signal">,
): Promise<StreamAllResult> {
	const stayed: StayedBook[] = [];
	const result = await runSequential({
		items: books,
		label: (book) => book.title,
		describeError,
		onProgress,
		run: async (book) => {
			const why = await streamBlockOf(book).catch((cause: unknown) => {
				throw new StreamCheckFailed(cause);
			});
			if (why) stayed.push({ item: book, why });
			else await stopKeepingOffline(book.id);
		},
	});
	return { ...result, succeeded: result.succeeded - stayed.length, stayed };
}
