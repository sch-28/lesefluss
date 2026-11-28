import { followLoweredRevision } from "../../pages/reader/external-position";
import { createPersistedWord } from "../../pages/reader/persisted-word";
import type {
	PositionWrite,
	PositionWriteInput,
	PositionWriteOutcome,
} from "../../pages/reader/position-write";
import type { PositionRow } from "../../services/db/queries/books";
import { writePendingPosition } from "../../services/pending-position";
import { registerPositionFlush } from "../../services/position-flush";
import { reportSaveDropped } from "../../services/telemetry/reader-events";
import type { SaveSource } from "../../test-hooks/reader";

type Save = { word: number; source: SaveSource; readAt: number; readStamp: number };
type Started = Save & { token: number; stamp: number; over: number };

/** Runs `run` after `ms`; returns its cancel. */
export type Schedule = (run: () => void, ms: number) => () => void;

const RETRY_DELAYS_MS = [500, 2000, 8000];
const FLUSH_RETRIES = 2;
const DISPOSE_WAIT_MS = 3000;

export const scheduleTimeout: Schedule = (run, ms) => {
	const timer = setTimeout(run, ms);
	return () => clearTimeout(timer);
};

export type SaveWriterOptions = {
	bookId: string;
	seriesId: string | null;
	contentRev: number;
	/** The row's revision and word as the reader opened it. */
	baseRev: number;
	persistedWord: number | null;
	/** `writeBookPosition` bound to a query client in the app. */
	write: (input: PositionWriteInput) => PositionWrite;
	/** `nextPositionRevision` in the app. */
	stampAt: (readAt: number, baseRev: number) => number;
	now: () => number;
	/** `over`: the revision the write was built on, now replaced by it. */
	onWritten?: (word: number, source: SaveSource, over: number) => void;
	/** A newer row won; the queued save, if any, was read before it and is not written. */
	onStale?: (row: PositionRow | null) => void;
	schedule?: Schedule;
	/** One delay per automatic retry of a failed newest save; after the last, only a flush retries. */
	retryDelaysMs?: readonly number[];
	disposeWaitMs?: number;
	/** Keeps a save that could not be written for the next mount to recover; the pending entry in the app. */
	handOff?: (save: Save) => void;
	/** Keeps a save waiting behind the write in flight, which a wedged DB queue never lands (§17 L11h); `handOff` by default, apart for tests. */
	keepQueued?: (save: Save) => void;
};

export type SaveWriter = {
	/** `read` carries a save read earlier, such as one recovered from the pending entry. */
	save(word: number, source: SaveSource, read?: { at: number; stamp?: number }): void;
	/**
	 * Writes the newest save, retrying a failed one a bounded number of times.
	 * Resolves true once it landed or nothing needs writing, false while it
	 * still failed. Waits as long as a write is in flight.
	 */
	flush(): Promise<boolean>;
	/** The row now holds `word` at `rev` (adopted from sync or a device). */
	adopt(word: number, rev: number): void;
	/** A pull left a row at `rev` out for the DB's newer one: the DB's word stands, later saves stamp above `rev`. */
	skipped(rev: number): void;
	/**
	 * A push lowered the row's revision `from` to `to` (the server's clamped
	 * stamp). Follows only while the writes still build on `from`: true then.
	 */
	lowered(from: number, to: number): boolean;
	/** Flushes for at most `disposeWaitMs`; a save still unwritten then goes to `handOff`. */
	dispose(): Promise<void>;
};

/**
 * Latest-wins: one write in flight, and of the saves behind it only the newest.
 * Each save is stamped when it is read, not when it is written, so a save that
 * waited behind a slow write cannot outrank a row another device stored meanwhile.
 */
export function createSaveWriter(options: SaveWriterOptions): SaveWriter {
	const { bookId, seriesId, contentRev, write, stampAt, now } = options;
	const schedule = options.schedule ?? scheduleTimeout;
	const retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS;
	const handOff =
		options.handOff ??
		((save: Save) =>
			writePendingPosition(bookId, save.word, save.readAt, contentRev, save.readStamp));
	const keepQueued = options.keepQueued ?? handOff;
	const persisted = createPersistedWord();
	persisted.set(options.persistedWord);
	let baseRev = options.baseRev;
	let lastLanded = options.baseRev;
	let inFlight: Save | null = null;
	let queued: Save | null = null;
	let failed: Save | null = null;
	let idleWaiters: (() => void)[] = [];
	let retries = 0;
	let cancelRetry: (() => void) | null = null;
	let disposed = false;

	const stopRetry = () => {
		cancelRetry?.();
		cancelRetry = null;
	};

	const retryFailed = () => {
		if (inFlight || queued || !failed) return;
		if (persisted.needsWrite(failed.word)) start(failed);
		else failed = null;
	};

	const scheduleRetry = () => {
		if (disposed || !failed || retries >= retryDelaysMs.length) return;
		const delay = retryDelaysMs[retries++];
		cancelRetry = schedule(() => {
			cancelRetry = null;
			retryFailed();
		}, delay);
	};

	const settleIdle = () => {
		if (inFlight || queued) return;
		const waiters = idleWaiters;
		idleWaiters = [];
		for (const resolve of waiters) resolve();
	};

	const start = (save: Save) => {
		stopRetry();
		if (save !== failed) retries = 0;
		failed = null;
		const token = persisted.begin(save.word);
		const { stamp, outcome } = write({
			bookId,
			seriesId,
			word: save.word,
			baseRev,
			contentRev,
			readAt: save.readAt,
			readStamp: save.readStamp,
		});
		const started: Started = { ...save, token, stamp, over: baseRev };
		baseRev = stamp;
		inFlight = save;
		void outcome
			.catch((): PositionWriteOutcome => ({ kind: "failed" }))
			.then((result) => finish(started, result));
	};

	const finish = (save: Started, result: PositionWriteOutcome) => {
		inFlight = null;
		if (result.kind === "written") {
			lastLanded = Math.max(lastLanded, save.stamp);
			persisted.landed(save.token, save.word, save.over);
			options.onWritten?.(save.word, save.source, save.over);
		} else if (result.kind === "failed") {
			baseRev = lastLanded;
			// A position adopted meanwhile is newer than this save's reading.
			failed = persisted.fail(save.token) ? save : null;
		} else {
			persisted.fail(save.token);
			const rowRev = result.row?.updatedAt ?? lastLanded;
			baseRev = Math.max(rowRev, lastLanded);
			// L11f/L11g: only a save read after the newer row may still replace it.
			if (queued && queued.readStamp <= rowRev) queued = null;
			if (!queued) options.onStale?.(result.row);
		}
		const next = queued;
		queued = null;
		if (next && persisted.needsWrite(next.word)) start(next);
		else scheduleRetry();
		settleIdle();
	};

	const save = (word: number, source: SaveSource, read?: { at: number; stamp?: number }) => {
		const readAt = read?.at ?? now();
		const readStamp = read?.stamp ?? stampAt(readAt, baseRev);
		const next: Save = { word, source, readAt, readStamp };
		if (inFlight) {
			queued = next;
			keepQueued(next);
			return;
		}
		if (!persisted.needsWrite(word)) {
			failed = null;
			return;
		}
		start(next);
	};

	const idle = () =>
		inFlight || queued ? new Promise<void>((resolve) => idleWaiters.push(resolve)) : null;

	const flush = async () => {
		for (let attempt = 0; ; attempt++) {
			retryFailed();
			await idle();
			if (!failed) return true;
			if (attempt >= FLUSH_RETRIES) return false;
		}
	};

	const unregister = registerPositionFlush(flush);

	return {
		save,
		flush,
		adopt(word, rev) {
			persisted.set(word, rev);
			baseRev = Math.max(baseRev, rev);
			lastLanded = Math.max(lastLanded, rev);
			failed = null;
		},
		skipped(rev) {
			baseRev = Math.max(baseRev, rev);
			lastLanded = Math.max(lastLanded, rev);
		},
		lowered(from, to) {
			const revs = followLoweredRevision({ base: baseRev, decided: to, lastLanded }, from, to);
			if (revs.base === baseRev) return false;
			baseRev = revs.base;
			lastLanded = revs.lastLanded;
			return true;
		},
		async dispose() {
			disposed = true;
			stopRetry();
			let cancelWait = () => {};
			const waited = new Promise<false>((resolve) => {
				cancelWait = schedule(() => resolve(false), options.disposeWaitMs ?? DISPOSE_WAIT_MS);
			});
			const landed = await Promise.race([flush(), waited]);
			cancelWait();
			const unwritten = queued ?? failed ?? inFlight;
			if (!landed && unwritten) {
				handOff(unwritten);
				reportSaveDropped(unwritten.source);
			}
			unregister();
		},
	};
}
