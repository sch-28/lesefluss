import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import {
	isSyncedOriginalFormat,
	ORIGINAL_PART_BYTES,
	type OriginalCompleteRequest,
	type OriginalCompleteResponse,
	type OriginalIncomplete,
	type OriginalListResponse,
	type OriginalPartsRequest,
	type OriginalPartsResponse,
	type OriginalQuotaExceeded,
	type OriginalRemoveRequest,
	type OriginalReserveRequest,
	type OriginalReserveResponse,
	originalPartBytes,
	originalPartCount,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { AuthedFetchError, authedFetch, REQUEST_TIMEOUT_MS, withDeadline } from "../authed-fetch";
import { syncKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import {
	deleteAllOriginalUploads,
	deleteOriginalUpload,
	getOriginalUpload,
	getOriginalUploads,
	handOverOriginalUpload,
	putOriginalUpload,
	updateOriginalUpload,
} from "../db/queries/original-uploads";
import type { Book, OriginalUpload } from "../db/schema";
import { openOriginal } from "../originals";
import type { ByteSource } from "../originals/paths";
import { isPageBook } from "../page-books";
import { queryClient } from "../query-client";
import { inThreadHasher, openPartHasher } from "./part-hash";
import { getServerYieldsTextOriginals } from "./server-text-originals";
import { stopSyncingFile } from "./synced-files";

export type SpaceRefusal = { needed: number; free: number; quota: number };

/** What the "Sync this file" row shows while this device has an upload of the book open. */
export type UploadView =
	| { phase: "preparing"; bytes: number; share: number }
	| { phase: "uploading"; bytes: number; sentBytes: number }
	| { phase: "paused"; bytes: number; sentBytes: number; offline: boolean }
	| { phase: "failed"; bytes: number; reason: string }
	| { phase: "refused"; bytes: number; refusal: SpaceRefusal }
	| { phase: "stored"; bytes: number };

/**
 * Only a book whose file on this device is the one the server knows it by:
 * a converted CBR keeps a CBZ whose fingerprint is not the book's. A copy's file
 * is the friend's to sync, not this account's. A text book's kept original
 * counts once its format syncs; a pasted or web text has none.
 */
export function canSyncFile(
	book: Pick<
		Book,
		| "positionUnit"
		| "deleted"
		| "filePath"
		| "originalSha256"
		| "sourceSha256"
		| "size"
		| "isCopy"
		| "originalFormat"
	>,
): boolean {
	return (
		(isPageBook(book) || isSyncedOriginalFormat(book.originalFormat?.toLowerCase())) &&
		!book.deleted &&
		!book.isCopy &&
		Boolean(book.filePath) &&
		Boolean(book.sourceSha256) &&
		book.originalSha256 === book.sourceSha256
	);
}

export const UPLOAD_REASONS = {
	notOnServer: "This book hasn't reached the sync server yet. Try again once it has synced.",
	busy: "This file is being uploaded or removed on another device. Try again in a few minutes.",
	tooMany: "Too many uploads are open on your account. Try again in a few minutes.",
	notSetUp: "File sync isn't set up on this server.",
	rejected: "The server didn't accept part of the file.",
	serverDown: "The sync server couldn't take the file right now.",
	unreadable: "The file can't be read on this device.",
	changed: "The file on this device has changed.",
	connection: "The connection keeps breaking off during the upload.",
} as const;

const RETRY_AFTER_NETWORK_MS = 30_000;
/** Generous enough for one ORIGINAL_PART_BYTES part over a slow mobile link. */
export const PART_TIMEOUT_MS = 5 * 60_000;
/**
 * A request that keeps failing while the device reports a connection is not a
 * dead spot but a store or proxy refusing it: each try may re-send a part over
 * mobile data, so the tries back off and then stop with a reason.
 */
const MAX_NETWORK_FAILURES = 5;
/** A reservation that lapsed mid-run is taken again at most this often before the run gives up. */
const MAX_RESERVATIONS_PER_RUN = 3;

class UploadStop extends Error {
	constructor(
		readonly view: "network" | "failed" | "refused" | "silent",
		readonly detail = "",
	) {
		super(detail || view);
	}
}

const views = new Map<string, UploadView>();
const listeners = new Set<() => void>();
const queue: string[] = [];
let running: { bookId: string; controller: AbortController; done: Promise<void> } | null = null;
let loaded: Promise<void> | null = null;
/** Bumped by a sign-out, so a load or a run begun before it never writes for the next account. */
let epoch = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const networkFailures = new Map<string, number>();
/** Books whose original goes up unasked: their run shows nothing until the user asks for it. */
const quiet = new Set<string>();

function setView(bookId: string, view: UploadView | null): void {
	if (view && quiet.has(bookId)) return;
	if (view) views.set(bookId, view);
	else views.delete(bookId);
	for (const listener of listeners) listener();
}

export function subscribeUploads(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getUploadView(bookId: string): UploadView | null {
	return views.get(bookId) ?? null;
}

function sentBytesBefore(bytes: number, nextPart: number): number {
	return Math.min(bytes, (nextPart - 1) * ORIGINAL_PART_BYTES);
}

function viewOfRow(
	row: OriginalUpload,
	phase: "uploading" | "paused",
	offline = false,
): UploadView {
	if (row.state === "failed")
		return { phase: "failed", bytes: row.bytes, reason: row.error || UPLOAD_REASONS.serverDown };
	if (row.state === "refused") {
		const refusal = parseRefusal(row.error);
		if (refusal) return { phase: "refused", bytes: row.bytes, refusal };
		return { phase: "failed", bytes: row.bytes, reason: UPLOAD_REASONS.rejected };
	}
	const sentBytes = sentBytesBefore(row.bytes, row.nextPart);
	if (phase === "paused") return { phase, bytes: row.bytes, sentBytes, offline };
	if (!row.partHashes) return { phase: "preparing", bytes: row.bytes, share: 0 };
	return { phase, bytes: row.bytes, sentBytes };
}

function parseRefusal(text: unknown): SpaceRefusal | null {
	try {
		const body = (typeof text === "string" ? JSON.parse(text) : text) as Partial<SpaceRefusal>;
		const { needed, free, quota } = body ?? {};
		if ([needed, free, quota].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) {
			return { needed, free, quota } as SpaceRefusal;
		}
	} catch {}
	return null;
}

/** Reads the open uploads into the views once per account. */
export function loadOriginalUploads(): Promise<void> {
	const at = epoch;
	loaded ??= getOriginalUploads()
		.then((rows) => {
			if (at !== epoch) return;
			for (const row of rows) {
				if (row.state !== "auto" && !views.has(row.bookId))
					setView(row.bookId, viewOfRow(row, "paused"));
			}
		})
		.catch((err) => {
			loaded = null;
			log.warn("sync", "could not read open file uploads:", err);
		});
	return loaded;
}

/**
 * Continues every upload left open, after a restart, a sync or when the
 * connection is back. One that stopped because its book had not reached the
 * server yet tries again: the sync may have brought it there.
 */
export async function resumeOriginalUploads(): Promise<void> {
	const at = epoch;
	await loadOriginalUploads();
	const rows = await getOriginalUploads();
	if (at !== epoch) return;
	for (const row of rows) {
		if (row.state === "failed" && row.error === UPLOAD_REASONS.notOnServer) {
			await retryOriginalUpload(row.bookId);
			if (at !== epoch) return;
		} else if (row.state === "active" || row.state === "auto") enqueue(row.bookId);
	}
	kick();
}

/** The user turned "Sync this file" on: the size shown next to the switch is the consent. */
export async function startOriginalUpload(book: Book): Promise<void> {
	if (!canSyncFile(book) || !book.sourceSha256) throw new Error("FILE_NOT_SYNCABLE");
	const at = epoch;
	await loadOriginalUploads();
	// biome-ignore lint/style/noNonNullAssertion: canSyncFile checked the path.
	const bytes = await originalFileBytes(book.filePath!);
	const kept = await getOriginalUpload(book.id);
	// A refusal or a failure already read the file: its part hashes still hold for the same file.
	const reuse = kept && kept.sha256 === book.sourceSha256 && kept.bytes === bytes;
	const row: OriginalUpload = {
		bookId: book.id,
		sha256: book.sourceSha256,
		bytes,
		partHashes: reuse ? kept.partHashes : null,
		uploadId: reuse ? kept.uploadId : null,
		nextPart: reuse ? kept.nextPart : 1,
		state: "active",
		error: null,
		updatedAt: Date.now(),
	};
	if (at !== epoch) return;
	await putOriginalUpload(row);
	networkFailures.delete(book.id);
	quiet.delete(book.id);
	setView(book.id, viewOfRow(row, "uploading"));
	enqueue(book.id);
	kick();
}

/**
 * A text book's original goes to Lesefluss cloud by default, in the space its
 * text, images and page books leave: the server refuses it rather than make
 * room, and a refusal only means it stays on this device.
 */
export async function queueTextOriginalUpload(bookId: string): Promise<void> {
	if (!(await getServerYieldsTextOriginals())) return;
	const book = await getBook(bookId);
	if (!book || isPageBook(book) || !canSyncFile(book) || !book.sourceSha256) return;
	// Kept in the user's own storage: Lesefluss cloud would take its place there.
	if (book.sourceConnectorId) return;
	if (await getOriginalUpload(bookId)) return;
	const at = epoch;
	// biome-ignore lint/style/noNonNullAssertion: canSyncFile checked the path.
	const bytes = await originalFileBytes(book.filePath!);
	if (at !== epoch) return;
	await putOriginalUpload({
		bookId,
		sha256: book.sourceSha256,
		bytes,
		partHashes: null,
		uploadId: null,
		nextPart: 1,
		state: "auto",
		error: null,
		updatedAt: Date.now(),
	});
	enqueue(bookId);
	kick();
}

/** The size of the book's own file, which `book.size` is not: that counts the text. */
export async function originalFileBytes(filePath: string): Promise<number> {
	return (await openOriginal(filePath)).size;
}

export async function retryOriginalUpload(bookId: string): Promise<void> {
	const row = await getOriginalUpload(bookId);
	if (!row) {
		setView(bookId, null);
		return;
	}
	await updateOriginalUpload(bookId, { state: "active", error: null });
	// Turned off while the row was read: the update found nothing to revive.
	if (!(await getOriginalUpload(bookId))) {
		setView(bookId, null);
		return;
	}
	networkFailures.delete(bookId);
	setView(bookId, viewOfRow({ ...row, state: "active", error: null }, "uploading"));
	enqueue(bookId);
	kick();
}

/**
 * Turning the switch off: stops the run, forgets it here and frees the
 * reservation (or the stored copy) on the server. The server may be out of
 * reach; an open reservation then lapses on its own within its TTL.
 */
export async function cancelOriginalUpload(bookId: string, sha256: string): Promise<void> {
	await forgetOriginalUpload(bookId);
	try {
		await stopSyncingFile(sha256);
	} catch (err) {
		log.warn("sync", "could not free the file's reservation:", err);
	}
	void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
}

/**
 * Forgets this device's upload of the book without asking the server: the
 * caller frees the server side. Waits for an aborted run to end, so a request
 * it already sent cannot land after the caller's own.
 */
export async function forgetOriginalUpload(bookId: string): Promise<void> {
	// The row goes first: a resume while the aborted run winds down then finds nothing to continue.
	await deleteOriginalUpload(bookId);
	dequeue(bookId);
	networkFailures.delete(bookId);
	const run = running?.bookId === bookId ? running : null;
	run?.controller.abort();
	await run?.done;
	setView(bookId, null);
}

/**
 * Settings' "Remove all" for text books' originals. This device's unsent ones go
 * first and wait out a running part, so none lands after the server's removal.
 */
export async function removeAllTextOriginals(): Promise<void> {
	for (const row of await getOriginalUploads()) {
		if (row.state === "auto") await forgetOriginalUpload(row.bookId);
	}
	const body: OriginalRemoveRequest = { allTextBooks: true };
	await authedFetch("/api/sync/originals/remove", { method: "POST", body: JSON.stringify(body) });
}

/** Account-scoped: the next account must never continue an upload into its space. */
export async function clearOriginalUploads(): Promise<void> {
	epoch++;
	queue.length = 0;
	running?.controller.abort();
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = null;
	networkFailures.clear();
	quiet.clear();
	for (const bookId of [...views.keys()]) setView(bookId, null);
	loaded = null;
	try {
		await deleteAllOriginalUploads();
	} catch (err) {
		// Never fails a sign-out; the database refuses queries only before the app has started.
		log.warn("sync", "could not clear open file uploads:", err);
	}
}

function enqueue(bookId: string): void {
	const isRunning = running?.bookId === bookId && !running.controller.signal.aborted;
	if (!isRunning && !queue.includes(bookId)) queue.push(bookId);
}

function dequeue(bookId: string): void {
	const at = queue.indexOf(bookId);
	if (at >= 0) queue.splice(at, 1);
}

function scheduleRetry(delayMs: number): void {
	if (retryTimer) return;
	retryTimer = setTimeout(() => {
		retryTimer = null;
		void resumeOriginalUploads();
	}, delayMs);
}

/** One file at a time: parallel uploads would only split the same connection. */
function kick(): void {
	if (running) return;
	const bookId = queue.shift();
	if (!bookId) return;
	const controller = new AbortController();
	const done = runUpload(bookId, controller.signal, epoch).finally(() => {
		running = null;
		kick();
	});
	running = { bookId, controller, done };
}

export async function isOnline(): Promise<boolean> {
	if (Capacitor.isNativePlatform()) return (await Network.getStatus()).connected;
	return typeof navigator === "undefined" || navigator.onLine !== false;
}

async function runUpload(bookId: string, signal: AbortSignal, at: number): Promise<void> {
	const row = await getOriginalUpload(bookId);
	if (!row || (row.state !== "active" && row.state !== "auto")) return;
	if (row.state === "auto") quiet.add(bookId);
	try {
		const bytes = await upload(row, signal);
		if (signal.aborted || at !== epoch) return;
		await deleteOriginalUpload(bookId);
		networkFailures.delete(bookId);
		markStored(row.sha256, bytes, row.state === "auto");
		setView(bookId, { phase: "stored", bytes });
		// Lazily: files imports this module. A book moving out of a connection leaves it now.
		void import("../files/move-out")
			.then((moves) => moves.finishPendingLeaves())
			.catch((err) => log.warn("sync", "finishing a move into Lesefluss cloud failed:", err));
	} catch (err) {
		if (signal.aborted || at !== epoch) return;
		await settleStop(bookId, toStop(err), signal);
	} finally {
		quiet.delete(bookId);
	}
}

/**
 * The server's list stays the truth for Synced: it learns the new file at once,
 * and once it has refetched, the "stored" view yields to it.
 */
function markStored(sha256: string, bytes: number, yields: boolean): void {
	queryClient.setQueryData<OriginalListResponse>(syncKeys.syncedFiles, (list) =>
		list && !list.files.some((file) => file.sha256 === sha256)
			? { ...list, files: [...list.files, { sha256, bytes, title: "", yields }] }
			: list,
	);
	void queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
}

/** The row's list, refetched since this run stored its file, has answered: the view has no more to add. */
export function dropStoredView(bookId: string): void {
	if (views.get(bookId)?.phase === "stored") setView(bookId, null);
}

function toStop(err: unknown): UploadStop {
	if (err instanceof UploadStop) return err;
	if (err instanceof AuthedFetchError) {
		if (err.status === 404) return new UploadStop("failed", UPLOAD_REASONS.notOnServer);
		if (err.status === 409) return new UploadStop("failed", UPLOAD_REASONS.busy);
		if (err.status === 429) return new UploadStop("failed", UPLOAD_REASONS.tooMany);
		if (err.status === 503) return new UploadStop("failed", UPLOAD_REASONS.notSetUp);
		if (err.status === 413) {
			const refusal = parseRefusal(err.body as Partial<OriginalQuotaExceeded> | null);
			if (refusal) return new UploadStop("refused", JSON.stringify(refusal));
			return new UploadStop("failed", UPLOAD_REASONS.rejected);
		}
		if (err.status >= 500) return new UploadStop("failed", UPLOAD_REASONS.serverDown);
		return new UploadStop("failed", UPLOAD_REASONS.rejected);
	}
	if (
		err instanceof Error &&
		(err.message === "Session expired" || err.message === "Not authenticated")
	) {
		// A 401 has already cleared every upload of the account on its way here; only a
		// missing token arrives with the row still there, and signing in again continues it.
		return new UploadStop("silent");
	}
	if (err instanceof TypeError || (err as { name?: unknown })?.name === "TimeoutError") {
		return new UploadStop("network");
	}
	if (err instanceof Error && err.message === "FILE_READ_FAILED") {
		return new UploadStop("failed", UPLOAD_REASONS.unreadable);
	}
	// The name only: a parse error can quote the response, which holds signed URLs.
	log.error("sync", "file upload failed:", err instanceof Error ? err.name : typeof err);
	return new UploadStop("failed", UPLOAD_REASONS.serverDown);
}

async function settleStop(bookId: string, stop: UploadStop, signal: AbortSignal): Promise<void> {
	const row = await getOriginalUpload(bookId);
	if (!row || signal.aborted) return;
	const settled = stop.view === "network" ? await backOff(row, signal) : stop;
	if (!settled) return;
	if (row.state === "auto") {
		await settleQuietly(row, settled);
		return;
	}
	if (settled.view === "silent") {
		setView(bookId, viewOfRow(row, "paused"));
		return;
	}
	const state = settled.view === "refused" ? "refused" : "failed";
	await updateOriginalUpload(bookId, { state, error: settled.detail });
	if (signal.aborted) return;
	setView(bookId, viewOfRow({ ...row, state, error: settled.detail }, "paused"));
}

const LEAVES_ORIGINAL_HERE: ReadonlySet<string> = new Set([
	UPLOAD_REASONS.notSetUp,
	UPLOAD_REASONS.rejected,
	UPLOAD_REASONS.unreadable,
	UPLOAD_REASONS.changed,
]);

/**
 * A stop that may pass, like a book the server does not know yet, waits for
 * the next sync; no room or a file the server won't take leaves the original
 * on this device.
 */
async function settleQuietly(row: OriginalUpload, stop: UploadStop): Promise<void> {
	setView(row.bookId, null);
	if (stop.view !== "refused" && !LEAVES_ORIGINAL_HERE.has(stop.detail)) return;
	log("sync", `a text book's original stays on this device (${stop.view})`);
	await deleteOriginalUpload(row.bookId);
}

/** Null while the upload waits to try again; the stop to keep once it has tried enough. */
async function backOff(row: OriginalUpload, signal: AbortSignal): Promise<UploadStop | null> {
	const { bookId } = row;
	const online = await isOnline();
	if (signal.aborted) return null;
	if (!online) {
		setView(bookId, viewOfRow(row, "paused", true));
		scheduleRetry(RETRY_AFTER_NETWORK_MS);
		return null;
	}
	const failures = (networkFailures.get(bookId) ?? 0) + 1;
	networkFailures.set(bookId, failures);
	if (failures < MAX_NETWORK_FAILURES) {
		setView(bookId, viewOfRow(row, "paused"));
		scheduleRetry(RETRY_AFTER_NETWORK_MS * 2 ** (failures - 1));
		return null;
	}
	networkFailures.delete(bookId);
	return new UploadStop("failed", UPLOAD_REASONS.connection);
}

/** A store without checksums has the server read the whole file back before complete answers (LESE-353). */
const COMPLETE_TIMEOUT_MS = 4 * 60_000;

async function postJson<T>(
	path: string,
	body: unknown,
	signal: AbortSignal,
	timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
	const res = await authedFetch(path, {
		method: "POST",
		body: JSON.stringify(body),
		signal: withDeadline(signal, timeoutMs),
	});
	return (await res.json()) as T;
}

async function liveBook(row: OriginalUpload): Promise<Book> {
	const book = await getBook(row.bookId);
	if (!book || !canSyncFile(book) || book.sourceSha256 !== row.sha256) {
		// Deleted or given another file: nothing of this upload applies any more, except to a kept merge copy.
		await handOverOriginalUpload(row.bookId, book?.mergedInto ?? null);
		setView(row.bookId, null);
		if (book?.mergedInto) enqueue(book.mergedInto);
		throw new UploadStop("silent");
	}
	return book;
}

async function hashParts(
	row: OriginalUpload,
	source: ByteSource,
	signal: AbortSignal,
): Promise<string[]> {
	const count = originalPartCount(row.bytes);
	let hasher = await openPartHasher();
	const readPart = (part: number) =>
		source.read((part - 1) * ORIGINAL_PART_BYTES, originalPartBytes(row.bytes, part), signal);
	try {
		const hashes: string[] = [];
		for (let part = 1; part <= count; part++) {
			signal.throwIfAborted();
			let hex: string;
			try {
				hex = await hasher.hash(await readPart(part));
			} catch (err) {
				if (signal.aborted || (err instanceof Error && err.message === "FILE_READ_FAILED")) {
					throw err;
				}
				// The worker failed after it started; the bytes went with it, so read the part again.
				log.warn("sync", "hash worker failed; hashing on the main thread:", err);
				hasher.close();
				hasher = inThreadHasher();
				hex = await hasher.hash(await readPart(part));
			}
			hashes.push(hex);
			signal.throwIfAborted();
			setView(row.bookId, { phase: "preparing", bytes: row.bytes, share: part / count });
		}
		return hashes;
	} finally {
		hasher.close();
	}
}

/** Resolves with the size of the stored file. */
async function upload(start: OriginalUpload, signal: AbortSignal): Promise<number> {
	const book = await liveBook(start);
	if (!(await isOnline())) throw new UploadStop("network");
	let source: ByteSource;
	try {
		// biome-ignore lint/style/noNonNullAssertion: canSyncFile checked the path.
		source = await openOriginal(book.filePath!);
	} catch {
		throw new UploadStop("failed", UPLOAD_REASONS.unreadable);
	}
	if (source.size === 0) throw new UploadStop("failed", UPLOAD_REASONS.unreadable);

	let row = start;
	let hashes = row.partHashes ? (JSON.parse(row.partHashes) as string[]) : null;
	if (hashes && source.size !== row.bytes) {
		await updateOriginalUpload(row.bookId, { partHashes: null, uploadId: null, nextPart: 1 });
		throw new UploadStop("failed", UPLOAD_REASONS.changed);
	}
	if (!hashes) {
		row = { ...row, bytes: source.size };
		hashes = await hashParts(row, source, signal);
		row = { ...row, partHashes: JSON.stringify(hashes) };
		await updateOriginalUpload(row.bookId, { bytes: row.bytes, partHashes: row.partHashes });
		// Hashing a large file takes a while: never reserve space for a book deleted meanwhile.
		await liveBook(row);
	}

	for (let reservation = 0; reservation < MAX_RESERVATIONS_PER_RUN; reservation++) {
		const request: OriginalReserveRequest = {
			bookId: row.bookId,
			sha256: row.sha256,
			bytes: row.bytes,
			partBytes: ORIGINAL_PART_BYTES,
			parts: hashes,
			...(row.state === "auto" ? { unasked: true as const } : {}),
		};
		const offer = await postJson<OriginalReserveResponse>(
			"/api/sync/originals/reserve",
			request,
			signal,
		);
		if (offer.status === "have") return row.bytes;
		if (offer.uploadId !== row.uploadId) {
			row = { ...row, uploadId: offer.uploadId, nextPart: 1 };
			await updateOriginalUpload(row.bookId, { uploadId: row.uploadId, nextPart: 1 });
		}
		setView(row.bookId, viewOfRow(row, "uploading"));
		const outcome = await sendAndComplete(row, source, signal);
		if (outcome === "stored") return row.bytes;
		row = { ...row, uploadId: null, nextPart: 1 };
		await updateOriginalUpload(row.bookId, { uploadId: null, nextPart: 1 });
	}
	throw new UploadStop("failed", UPLOAD_REASONS.serverDown);
}

type SendOutcome = "stored" | "lapsed";

/** Sends from the first unsent part, then whatever the server still misses. */
async function sendAndComplete(
	row: OriginalUpload,
	source: ByteSource,
	signal: AbortSignal,
): Promise<SendOutcome> {
	// biome-ignore lint/style/noNonNullAssertion: set by the reservation just before.
	const uploadId = row.uploadId!;
	const count = originalPartCount(row.bytes);
	let pending = Array.from({ length: count - row.nextPart + 1 }, (_, i) => row.nextPart + i);
	for (let round = 0; round < 3; round++) {
		const sent = await sendParts(row, uploadId, pending, source, signal, round === 0);
		if (sent === "lapsed") return "lapsed";
		const body: OriginalCompleteRequest = { uploadId };
		try {
			await postJson<OriginalCompleteResponse>(
				"/api/sync/originals/complete",
				body,
				signal,
				COMPLETE_TIMEOUT_MS,
			);
			return "stored";
		} catch (err) {
			if (!(err instanceof AuthedFetchError)) throw err;
			if (err.status === 404 || err.status === 410) return "lapsed";
			if (err.status === 422) {
				// The parts on the server are not this file's: read the file again on the next try.
				await updateOriginalUpload(row.bookId, { partHashes: null, uploadId: null, nextPart: 1 });
				throw new UploadStop("failed", UPLOAD_REASONS.rejected);
			}
			const missing = (err.body as Partial<OriginalIncomplete> | null)?.missingParts;
			if (err.status !== 409 || !Array.isArray(missing)) throw err;
			pending = missing.filter((n) => Number.isInteger(n) && n >= 1 && n <= count);
		}
	}
	throw new UploadStop("failed", UPLOAD_REASONS.rejected);
}

type SignedPart = OriginalPartsResponse["parts"][number];

async function sendParts(
	row: OriginalUpload,
	uploadId: string,
	partNumbers: readonly number[],
	source: ByteSource,
	signal: AbortSignal,
	/** Only the first pass runs in order from `nextPart`; a resend of missing parts never moves it back. */
	isFirstPass: boolean,
): Promise<"sent" | "lapsed"> {
	let signed = new Map<number, SignedPart>();
	const window = async (from: number): Promise<boolean> => {
		const body: OriginalPartsRequest = { uploadId, from };
		try {
			const res = await postJson<OriginalPartsResponse>("/api/sync/originals/parts", body, signal);
			signed = new Map(res.parts.map((part) => [part.partNumber, part]));
			return true;
		} catch (err) {
			if (err instanceof AuthedFetchError && err.status === 404) return false;
			throw err;
		}
	};
	for (const partNumber of partNumbers) {
		await liveBook(row);
		if (!signed.has(partNumber) && !(await window(partNumber))) return "lapsed";
		const offset = (partNumber - 1) * ORIGINAL_PART_BYTES;
		const bytes = await source.read(offset, originalPartBytes(row.bytes, partNumber), signal);
		let status = await putPart(signed.get(partNumber), bytes, signal);
		signal.throwIfAborted();
		// A URL signed before a long pause may have run out: sign once more before giving up.
		if (status === 403) {
			if (!(await window(partNumber))) return "lapsed";
			status = await putPart(signed.get(partNumber), bytes, signal);
			signal.throwIfAborted();
		}
		if (status < 200 || status >= 300) {
			log.warn("sync", `file upload: part ${partNumber} refused (${status})`);
			if (status >= 500) throw new UploadStop("failed", UPLOAD_REASONS.serverDown);
			throw new UploadStop("failed", UPLOAD_REASONS.rejected);
		}
		// The connection carried a whole part: the breaks counted so far were not one dead link.
		networkFailures.delete(row.bookId);
		if (isFirstPass) {
			await updateOriginalUpload(row.bookId, { nextPart: partNumber + 1 });
			signal.throwIfAborted();
			setView(row.bookId, {
				phase: "uploading",
				bytes: row.bytes,
				sentBytes: sentBytesBefore(row.bytes, partNumber + 1),
			});
		}
	}
	return "sent";
}

/**
 * Plain fetch, never `authedFetch`: the URL is signed for the store and must
 * not reach a log, and the store must not see the account's token.
 */
async function putPart(
	part: SignedPart | undefined,
	bytes: Uint8Array,
	signal: AbortSignal,
): Promise<number> {
	if (!part) throw new UploadStop("failed", UPLOAD_REASONS.rejected);
	const res = await fetch(part.url, {
		method: "PUT",
		headers: part.headers,
		body: bytes as BodyInit,
		signal: withDeadline(signal, PART_TIMEOUT_MS),
		credentials: "omit",
	});
	return res.status;
}

export function _resetOriginalUploadsForTests(): void {
	views.clear();
	listeners.clear();
	queue.length = 0;
	running?.controller.abort();
	running = null;
	loaded = null;
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = null;
	networkFailures.clear();
	quiet.clear();
}

/** Resolves once no upload runs or waits; for tests. */
export async function _settledForTests(): Promise<void> {
	while (running || queue.length > 0) await new Promise((resolve) => setTimeout(resolve, 0));
}
