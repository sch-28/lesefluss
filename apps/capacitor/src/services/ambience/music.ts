import { toast } from "../../components/toast";
import { createRunStore } from "../../pages/library/run-store";
import { log } from "../../utils/log";
import { sha256OfRanges, writeOriginal } from "../originals";
import { serialized } from "../originals/locks";
import { isPartName, type OriginalsBackend } from "../originals/paths";
import { freeBytes } from "../originals/stream";
import {
	fetchMusicIndex,
	fetchPiece,
	MusicError,
	type MusicErrorKind,
	type MusicIndex,
} from "./music-fetch";
import { musicStore, pieceFileName } from "./music-store";
import { PIANO_PIECES, type PianoPiece } from "./pieces";

export type MusicState = {
	/**
	 * `unavailable`: no download can be offered (no storage, or the catalog did not
	 * answer the last check). Pieces already on the device still play.
	 */
	availability: "unavailable" | "not-downloaded" | "partly" | "downloaded";
	isChecking: boolean;
	/** The catalog was asked once, whatever it answered. */
	hasChecked: boolean;
	/** The last time the catalog was asked, there was no connection. */
	isOffline: boolean;
	/** The pieces on the device, in manifest order. */
	pieces: readonly PianoPiece[];
	bytesPresent: number;
	/** How many there are with the ones a download would fetch. */
	pieceCount: number;
	/** What a download would fetch now; 0 while the catalog has not answered. */
	bytesMissing: number;
	run: { doneBytes: number; totalBytes: number; isCancelling: boolean } | null;
	/** Why there is no more here: how the last download ended early, or a removal without a connection. */
	error: MusicErrorKind | null;
	/** A first download was asked for: piano goes into the mix with its first piece, so one that brings none leaves no silent row. */
	isAwaited: boolean;
};

const KEY = "piano";
const runs = createRunStore<MusicState>({
	availability: "unavailable",
	isChecking: false,
	hasChecked: false,
	isOffline: false,
	pieces: [],
	pieceCount: PIANO_PIECES.length,
	bytesPresent: 0,
	bytesMissing: 0,
	run: null,
	error: null,
	isAwaited: false,
});

export const getMusicState = () => runs.get(KEY);
/** For code outside a component; does not count as watched. */
export const subscribeMusic = runs.subscribe;
/** The state for a component; counts as watched while it is mounted. */
export const useMusicState = () => runs.useRun(KEY);

export const isMusicSupported = () => PIANO_PIECES.length > 0 && musicStore() !== null;

export const MUSIC_ERRORS: Record<MusicErrorKind, string> = {
	"needs-connection": "Needs a connection",
	unavailable: "Not available right now",
	"not-enough-space": "Not enough space",
	failed: "Couldn't download",
};

/** How a download that was not cancelled ended. */
export const musicOutcome = (error: MusicErrorKind | null) =>
	error ? `Piano pieces: ${MUSIC_ERRORS[error].toLowerCase()}` : "Piano pieces are on this device";

const patch = (next: Partial<MusicState>) => runs.set(KEY, { ...runs.get(KEY), ...next });

/** The last check's answer; null when it got none. */
let index: MusicIndex | null = null;
/** Why the last check got no answer. */
let indexError: unknown = null;
const wasOffline = () => indexError instanceof MusicError && indexError.kind === "needs-connection";
let checking: Promise<void> | null = null;
let running: Promise<void> | null = null;
let runSignal: AbortSignal | null = null;
/** Download was tapped while a cancelled run still ends. */
let isRestartQueued = false;
let removing: Promise<boolean> | null = null;

const bytesOf = (pieces: readonly PianoPiece[]) =>
	pieces.reduce((sum, piece) => sum + piece.bytes, 0);

/** An id can be withdrawn and come back as another recording, which the catalog then serves. */
const isWithdrawn = (piece: PianoPiece) =>
	!!index && index.withdrawnIds.has(piece.id) && !index.served.has(piece.hash);

async function isStored(store: OriginalsBackend, piece: PianoPiece): Promise<boolean> {
	try {
		return await store.has(pieceFileName(piece), piece.bytes);
	} catch (err) {
		log.warn("music", "a stored piece could not be looked up:", err);
		return false;
	}
}

async function dropFile(store: OriginalsBackend, name: string): Promise<void> {
	try {
		await serialized(name, async () => {
			if (await store.has(name)) await store.remove(name);
		});
	} catch (err) {
		log.warn("music", `${name} could not be removed:`, err);
	}
}

let reads = 0;

/** Derives the state from the files. The read that started last wins: it has seen every earlier change. */
async function readFiles(): Promise<void> {
	const read = ++reads;
	const store = musicStore();
	const stored = await Promise.all(
		PIANO_PIECES.map((piece) => (store ? isStored(store, piece) : false)),
	);
	if (read !== reads) return;
	const pieces = PIANO_PIECES.filter((piece, i) => stored[i] && !isWithdrawn(piece));
	const missing = missingFrom(pieces);
	patch({
		availability: availabilityOf(pieces, missing),
		isOffline: wasOffline(),
		pieces,
		pieceCount: index ? pieces.length + missing.length : PIANO_PIECES.length,
		bytesPresent: bytesOf(pieces),
		bytesMissing: bytesOf(missing),
	});
}

function missingFrom(present: readonly PianoPiece[]): PianoPiece[] {
	return PIANO_PIECES.filter((piece) => index?.served.has(piece.hash) && !present.includes(piece));
}

function availabilityOf(
	present: readonly PianoPiece[],
	missing: readonly PianoPiece[],
): MusicState["availability"] {
	if (present.length > 0 && present.length === PIANO_PIECES.length) return "downloaded";
	if (!index) return "unavailable";
	if (missing.length > 0) return present.length > 0 ? "partly" : "not-downloaded";
	const isComplete = PIANO_PIECES.every((piece) => present.includes(piece) || isWithdrawn(piece));
	return present.length > 0 && isComplete ? "downloaded" : "unavailable";
}

let asks = 0;
let lastApplied = 0;

/** An answer that arrives after the one to a later question is out of date. */
function applyIndex(ask: number, next: MusicIndex | null, err: unknown = null): void {
	if (ask < lastApplied) return;
	lastApplied = ask;
	index = next;
	indexError = err;
}

/** Asks the catalog what it serves and drops what it took back. */
async function askCatalog(store: OriginalsBackend, signal?: AbortSignal): Promise<void> {
	const ask = ++asks;
	try {
		applyIndex(ask, await fetchMusicIndex(signal));
	} catch (err) {
		if (!signal?.aborted) applyIndex(ask, null, err);
		throw err;
	}
	for (const piece of PIANO_PIECES.filter(isWithdrawn)) await dropFile(store, pieceFileName(piece));
}

/** Reads the files, then asks the catalog. Offline, nothing is deleted. */
export function checkMusic(): Promise<void> {
	checking ??= check().finally(() => {
		checking = null;
	});
	return checking;
}

async function check(): Promise<void> {
	const store = musicStore();
	if (!store || PIANO_PIECES.length === 0) return;
	patch({ isChecking: true });
	try {
		await readFiles();
		await askCatalog(store).catch((err) => log.warn("music", "no answer from the catalog:", err));
		await readFiles();
		if (getMusicState().availability === "downloaded") patch({ error: null });
	} finally {
		patch({ isChecking: false, hasChecked: true });
	}
}

export const isAwaitingPiece = () => getMusicState().isAwaited;

export const hasAwaitedPiece = () => isAwaitingPiece() && getMusicState().pieces.length > 0;

/** The mix has taken the piano, or its user has decided on it since. */
export const stopAwaitingPiece = () => patch({ isAwaited: false });

/** One download at a time; it goes on when the page that started it is left. Never rejects. */
export function startMusicDownload(): Promise<void> {
	if (running) {
		if (!runSignal?.aborted) return running;
		isRestartQueued = true;
		return running.then(() => (isRestartQueued ? startMusicDownload() : (running ?? undefined)));
	}
	isRestartQueued = false;
	const store = musicStore();
	if (!store || PIANO_PIECES.length === 0) return Promise.resolve();
	const { signal } = runs.begin(KEY);
	runSignal = signal;
	const before = getMusicState().error;
	patch({
		run: { doneBytes: 0, totalBytes: getMusicState().bytesMissing, isCancelling: false },
		error: null,
		isAwaited: getMusicState().pieces.length === 0,
	});
	running = download(store, signal)
		.catch((err): MusicErrorKind | null => {
			if (signal.aborted) return null;
			log.warn("music", "download ended early:", err);
			return err instanceof MusicError ? err.kind : "failed";
		})
		.then(async (ended) => {
			await readFiles();
			running = null;
			// The catalog can answer and yet serve none of the pieces.
			const isEmpty = !signal.aborted && getMusicState().pieces.length === 0;
			// Cancelled before the catalog answered, there is still nothing to offer but another try.
			const cancelled = index ? null : before;
			const error = signal.aborted ? cancelled : (ended ?? (isEmpty ? "failed" : null));
			const { pieces, isAwaited } = getMusicState();
			patch({ run: null, error, isAwaited: isAwaited && pieces.length > 0 });
			if (!signal.aborted) announce(error);
		});
	return running;
}

/** The mixer shows how a download ended; while it is closed a toast does. */
function announce(error: MusicErrorKind | null): void {
	if (runs.isWatched(KEY)) return;
	if (error) toast.error(musicOutcome(error));
	else toast.success(musicOutcome(null));
}

export function cancelMusicDownload(): void {
	isRestartQueued = false;
	const { run } = getMusicState();
	if (!run) return;
	runs.abort(KEY);
	patch({ run: { ...run, isCancelling: true } });
}

/** Resolves with the reason a piece was skipped, if any. */
async function download(
	store: OriginalsBackend,
	signal: AbortSignal,
): Promise<MusicErrorKind | null> {
	await removing;
	await askCatalog(store, signal);
	await readFiles();
	const missing = missingFrom(getMusicState().pieces);
	const totalBytes = bytesOf(missing);
	let finished = 0;
	let skipped: MusicErrorKind | null = null;
	const report = (received: number) => {
		const { run } = getMusicState();
		if (run) patch({ run: { ...run, totalBytes, doneBytes: finished + received } });
	};
	report(0);
	for (const piece of missing) {
		if (signal.aborted) break;
		try {
			await serialized(pieceFileName(piece), () => storePiece(store, piece, signal, report));
			finished += piece.bytes;
			await readFiles();
		} catch (err) {
			// A damaged or missing file on the server must not keep the other pieces away.
			if (signal.aborted || !(err instanceof MusicError) || err.kind !== "failed") throw err;
			log.warn("music", `${piece.id} skipped:`, err);
			skipped = err.kind;
		}
		report(0);
	}
	return signal.aborted ? null : skipped;
}

async function storePiece(
	store: OriginalsBackend,
	piece: PianoPiece,
	signal: AbortSignal,
	onBytes: (received: number) => void,
): Promise<void> {
	if (await store.has(pieceFileName(piece), piece.bytes)) return;
	try {
		const chunks = fetchPiece(piece, signal, onBytes);
		await writeOriginal(store, pieceFileName(piece), chunks, piece.hash, { replace: true });
	} catch (err) {
		if (err instanceof MusicError) throw err;
		if (err instanceof Error && err.message === "ORIGINAL_HASH_MISMATCH")
			throw new MusicError("failed");
		throw (await isFull(err, piece.bytes)) ? new MusicError("not-enough-space") : err;
	}
}

/** Android's file errors do not always name the full disk, so the free space decides too. */
async function isFull(err: unknown, needed: number): Promise<boolean> {
	const { name = "", message = "" } = (err ?? {}) as { name?: string; message?: string };
	if (/QuotaExceeded|ENOSPC|no space/i.test(`${name} ${message}`)) return true;
	const free = await freeBytes();
	return free !== null && free < needed;
}

/** Ends a download in flight, then deletes every stored file; false when some stayed. Never rejects. */
export function removeMusic(): Promise<boolean> {
	cancelMusicDownload();
	removing ??= removeAll().finally(() => {
		removing = null;
	});
	return removing;
}

async function removeAll(): Promise<boolean> {
	await running;
	const store = musicStore();
	if (!store) return true;
	let isEmpty = false;
	try {
		for (const { name } of await store.list()) await dropFile(store, name);
		isEmpty = (await store.list()).length === 0;
	} catch (err) {
		log.warn("music", "the stored pieces could not be listed:", err);
	}
	await readFiles();
	if (isEmpty) patch({ error: wasOffline() ? "needs-connection" : null });
	return isEmpty;
}

/** For a piece that did not play: a damaged file is deleted, so the piece can be downloaded again. */
export async function recheckPiece(piece: PianoPiece): Promise<void> {
	const store = musicStore();
	if (!store) return;
	const name = pieceFileName(piece);
	try {
		await serialized(name, async () => {
			if (!(await store.has(name, piece.bytes))) return;
			const read = (offset: number, length: number) => store.readRange(name, offset, length);
			if ((await sha256OfRanges(piece.bytes, read)) !== piece.hash) await store.remove(name);
		});
	} catch (err) {
		log.warn("music", `${piece.id} could not be checked:`, err);
	}
	await readFiles();
	const { pieces, run } = getMusicState();
	if (!run && !pieces.includes(piece) && !isWithdrawn(piece)) patch({ error: "failed" });
}

/** Another tab may be writing a younger part. */
const PART_MAX_AGE_MS = 60 * 60 * 1000;

/** Deletes files an update took out of the manifest and what a killed download left. */
export async function sweepMusic(now = Date.now()): Promise<void> {
	const store = musicStore();
	if (!store) return;
	const wanted = new Set(PIANO_PIECES.map(pieceFileName));
	for (const { name, modifiedAt } of await store.list()) {
		if (wanted.has(name)) continue;
		if (isPartName(name) && now - modifiedAt < PART_MAX_AGE_MS) continue;
		await dropFile(store, name);
	}
}

let hasStarted = false;

/** Once per app run. Asks the catalog only when pieces are stored, which it may have taken back. */
export function startMusicMaintenance(): void {
	if (hasStarted) return;
	hasStarted = true;
	void (async () => {
		await sweepMusic();
		await readFiles();
		if (getMusicState().pieces.length > 0) await checkMusic();
	})().catch((err) => log.warn("music", "clean-up failed:", err));
}
