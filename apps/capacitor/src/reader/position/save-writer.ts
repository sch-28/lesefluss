import { createPersistedWord } from "../../pages/reader/persisted-word";
import type {
	PositionWrite,
	PositionWriteInput,
	PositionWriteOutcome,
} from "../../pages/reader/position-write";
import type { PositionRow } from "../../services/db/queries/books";
import { registerPositionFlush } from "../../services/position-flush";
import type { SaveSource } from "../../test-hooks/reader";

type Save = { word: number; source: SaveSource; readAt: number; readStamp: number };
type Started = Save & { token: number; stamp: number; adoptions: number };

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
	onWritten?: (word: number, source: SaveSource) => void;
	/** A newer row won; the queued save, if any, was read before it and is not written. */
	onStale?: (row: PositionRow | null) => void;
};

export type SaveWriter = {
	save(word: number, source: SaveSource): void;
	/** Restarts a failed newest save, then resolves once nothing is queued or in flight. */
	flush(): Promise<void>;
	/** The row now holds `word` at `rev` (adopted from sync or a device). */
	adopt(word: number, rev: number): void;
	dispose(): Promise<void>;
};

/**
 * Latest-wins: one write in flight, and of the saves behind it only the newest.
 * Each save is stamped when it is read, not when it is written, so a save that
 * waited behind a slow write cannot outrank a row another device stored meanwhile.
 */
export function createSaveWriter(options: SaveWriterOptions): SaveWriter {
	const { bookId, seriesId, contentRev, write, stampAt, now } = options;
	const persisted = createPersistedWord();
	persisted.set(options.persistedWord);
	let baseRev = options.baseRev;
	let lastLanded = options.baseRev;
	let inFlight: Save | null = null;
	let queued: Save | null = null;
	let failed: Save | null = null;
	let idleWaiters: (() => void)[] = [];
	let adoptions = 0;

	const settleIdle = () => {
		if (inFlight || queued) return;
		const waiters = idleWaiters;
		idleWaiters = [];
		for (const resolve of waiters) resolve();
	};

	const start = (save: Save) => {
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
		baseRev = stamp;
		inFlight = save;
		const started: Started = { ...save, token, stamp, adoptions };
		void outcome
			.catch((): PositionWriteOutcome => ({ kind: "failed" }))
			.then((result) => finish(started, result));
	};

	const finish = (save: Started, result: PositionWriteOutcome) => {
		inFlight = null;
		if (result.kind === "written") {
			lastLanded = save.stamp;
			options.onWritten?.(save.word, save.source);
		} else if (result.kind === "failed") {
			persisted.fail(save.token);
			baseRev = lastLanded;
			// A position adopted meanwhile is newer than this save's reading.
			failed = save.adoptions === adoptions ? save : null;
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
		settleIdle();
	};

	const save = (word: number, source: SaveSource) => {
		const readAt = now();
		const next: Save = { word, source, readAt, readStamp: stampAt(readAt, baseRev) };
		if (inFlight) {
			queued = next;
			return;
		}
		if (!persisted.needsWrite(word)) {
			failed = null;
			return;
		}
		start(next);
	};

	const flush = () => {
		if (!inFlight && !queued && failed && persisted.needsWrite(failed.word)) start(failed);
		if (!inFlight && !queued) return Promise.resolve();
		return new Promise<void>((resolve) => idleWaiters.push(resolve));
	};

	const unregister = registerPositionFlush(flush);

	return {
		save,
		flush,
		adopt(word, rev) {
			persisted.set(word);
			baseRev = Math.max(baseRev, rev);
			lastLanded = Math.max(lastLanded, rev);
			failed = null;
			adoptions++;
		},
		async dispose() {
			await flush();
			unregister();
		},
	};
}
