import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { Preferences } from "@capacitor/preferences";
import { log } from "../../utils/log";
import { bookKeys, isBookPayloadKey, socialKeys } from "../db/hooks/query-keys";
import { listUnfingerprintedStorageBooks } from "../db/queries/page-books";
import { isNetworkMetered } from "../device-info";
import { queryClient } from "../query-client";
import { pushSync } from "../sync";
import { readStorageFingerprint } from "./storage-fingerprint";

const QUEUE_KEY = "storage-fingerprint-queue";
const READS_AT_ONCE = 2;
const BOOKS_PER_SEND = 10;
export const MAX_FINGERPRINT_ATTEMPTS = 3;
/** A storage-wide fault can reach the queue as a per-file code: a mark is not forever. */
export const FINGERPRINT_MARK_MS = 7 * 24 * 60 * 60 * 1000;
/** Failures another try can't fix: the book is marked at once. */
export const FINAL_FINGERPRINT_CODES = new Set([
	"IMPORT_TOO_LARGE",
	"FINGERPRINT_OTHER_FILE",
	"SOURCE_NO_RANGES",
	"SOURCE_NOT_FOUND",
]);
/** The whole connection failed, no fault of the book's: the rest of its books wait for the next pass. */
const CONNECTION_CODES = new Set([
	"SOURCE_UNREACHABLE",
	"SOURCE_OFFLINE",
	"SOURCE_REFUSED",
	"SOURCE_NOT_SET_UP",
	"SOURCE_LOGIN_NEEDED",
	"SOURCE_LOGIN_REJECTED",
]);

type QueueState = {
	/** Read before the rest, oldest request first. */
	priority: string[];
	failed: Record<string, { attempts: number; code: string; at?: number }>;
};

let state: QueueState | null = null;
let holds = 0;
/** Counts trips to the background: a read the OS cut off there is no failure of the book. */
let awayTrips = 0;
let pass: Promise<void> | null = null;
let passAgain = false;
let stopListening: (() => void) | null = null;
/** The reads under way: a read stops at once when the queue may read no more. */
const reading = new Set<AbortController>();
/** Counts aborts, so a worker that was between its check and its read when one came reads nothing. */
let aborts = 0;
/** Connections whose last read here failed as a whole. */
const unreachableConnections = new Set<string>();

function abortReads(): void {
	aborts++;
	for (const controller of reading) controller.abort();
}

async function load(): Promise<QueueState> {
	if (state) return state;
	try {
		const { value } = await Preferences.get({ key: QUEUE_KEY });
		const parsed = value ? (JSON.parse(value) as Partial<QueueState>) : {};
		state = {
			priority: Array.isArray(parsed.priority) ? parsed.priority : [],
			failed: parsed.failed && typeof parsed.failed === "object" ? parsed.failed : {},
		};
	} catch {
		state = { priority: [], failed: {} };
	}
	return state;
}

/** Callers build `next` from `state` read after their last await, so no change is lost. */
async function save(next: QueueState): Promise<void> {
	state = next;
	await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify(next) });
}

const isExpired = (failed: { at?: number }) => Date.now() - (failed.at ?? 0) >= FINGERPRINT_MARK_MS;

const isMarked = (s: QueueState, id: string) => {
	const failed = s.failed[id];
	return (
		!!failed &&
		!isExpired(failed) &&
		(FINAL_FINGERPRINT_CODES.has(failed.code) || failed.attempts >= MAX_FINGERPRINT_ATTEMPTS)
	);
};

async function mayRead(): Promise<boolean> {
	if (!stopListening || holds > 0 || document.visibilityState === "hidden") return false;
	if (!Capacitor.isNativePlatform()) return true;
	try {
		if (!(await CapacitorApp.getState()).isActive) return false;
		if ((await Network.getStatus()).connectionType !== "wifi") return false;
		return !(await isNetworkMetered());
	} catch {
		return false;
	}
}

/** The books of these whose file the queue gave up on, with why, until they are retried. */
export async function fingerprintsGivenUp(
	bookIds: readonly string[],
): Promise<{ bookId: string; code: string }[]> {
	const s = await load();
	return bookIds.flatMap((bookId) => {
		const failed = s.failed[bookId];
		return failed && isMarked(s, bookId) ? [{ bookId, code: failed.code }] : [];
	});
}

/** The connections this device could not reach when it last tried to read from them. */
export function fingerprintConnectionsDown(): ReadonlySet<string> {
	return new Set(unreachableConnections);
}

/**
 * Reads these books before the rest, e.g. the ones a list was just shared with.
 * With `retry`, a marked book gets another try.
 */
export async function prioritiseFingerprints(
	bookIds: readonly string[],
	{ retry = true }: { retry?: boolean } = {},
): Promise<void> {
	if (bookIds.length === 0) return;
	await load();
	const s = state as QueueState;
	const failed = { ...s.failed };
	if (retry) for (const id of bookIds) delete failed[id];
	await save({ priority: [...new Set([...s.priority, ...bookIds])], failed });
	kickFingerprintQueue();
}

/**
 * Pauses the queue while the reader streams a book from the user's storage:
 * its pages would wait behind the files read here, so the reads under way stop too.
 */
export function holdFingerprintQueue(): () => void {
	holds++;
	abortReads();
	let isReleased = false;
	return () => {
		if (isReleased) return;
		isReleased = true;
		holds--;
		if (holds === 0) kickFingerprintQueue();
	};
}

/** Starts a pass when none runs; one that runs reads the library again once it ends. */
export function kickFingerprintQueue(): void {
	if (!stopListening) return;
	if (pass) {
		passAgain = true;
		return;
	}
	pass = runPass()
		.catch((err) => log.warn("connectors", "fingerprint queue pass failed:", err))
		.finally(() => {
			pass = null;
			if (passAgain && stopListening) {
				passAgain = false;
				kickFingerprintQueue();
			}
		});
}

async function runPass(): Promise<void> {
	await load();
	const books = await listUnfingerprintedStorageBooks();
	const connectorOf = new Map(books.map((b) => [b.id, b.connectorId]));
	const s = state as QueueState;
	const priority = s.priority.filter((id) => connectorOf.has(id));
	const failed = Object.fromEntries(Object.entries(s.failed).filter(([id]) => connectorOf.has(id)));
	if (
		priority.length !== s.priority.length ||
		Object.keys(failed).length !== Object.keys(s.failed).length
	)
		await save({ priority, failed });

	const isNative = Capacitor.isNativePlatform();
	const taken = new Set<string>();
	const downConnectors = new Set<string>();
	const isReadable = (id: string) => {
		const connectorId = connectorOf.get(id);
		return (
			connectorId !== undefined &&
			!taken.has(id) &&
			!downConnectors.has(connectorId) &&
			!isMarked(state as QueueState, id)
		);
	};
	// Picked live, so a list shared while a pass runs is read next.
	const nextId = () =>
		(state as QueueState).priority.find(isReadable) ??
		(isNative ? books.find((b) => isReadable(b.id))?.id : undefined);

	let unsent: string[] = [];
	let sentAny = false;
	let sending: Promise<void> = Promise.resolve();
	const send = () => {
		const batch = unsent;
		unsent = [];
		sending = sending.then(async () => {
			if (await sendBatch(batch)) sentAny = true;
		});
		return sending;
	};
	const worker = async () => {
		for (;;) {
			const abortsBefore = aborts;
			if (!(await mayRead())) return;
			if (aborts !== abortsBefore) continue;
			const id = nextId();
			if (!id) return;
			taken.add(id);
			const connectorId = connectorOf.get(id) as string;
			const tripsBefore = awayTrips;
			const controller = new AbortController();
			reading.add(controller);
			try {
				await readStorageFingerprint(id, { signal: controller.signal });
				unreachableConnections.delete(connectorId);
				unsent.push(id);
				if (unsent.length >= BOOKS_PER_SEND) await send();
			} catch (err) {
				// Cut off by leaving the app or Wi-Fi, or by the reader: no fault of the book's.
				if (controller.signal.aborted || awayTrips !== tripsBefore || !(await mayRead())) return;
				const code = err instanceof Error ? err.message : "FAILED";
				if (CONNECTION_CODES.has(code)) {
					downConnectors.add(connectorId);
					unreachableConnections.add(connectorId);
				} else await markFailure(id, code);
			} finally {
				reading.delete(controller);
			}
		}
	};
	// Settled, not all: a worker that throws must not leave the other reading past its pass.
	for (const ended of await Promise.allSettled(Array.from({ length: READS_AT_ONCE }, worker)))
		if (ended.status === "rejected")
			log.warn("connectors", "fingerprint pass worker failed:", ended.reason);
	if (unsent.length > 0) await send();
	await sending;
	// Once per pass: each link run reads every received list with gaps.
	if (sentAny) await linkSharedCopiesSoon();
}

async function markFailure(bookId: string, code: string): Promise<void> {
	await load();
	const s = state as QueueState;
	const before = s.failed[bookId];
	const attempts = (before && !isExpired(before) ? before.attempts : 0) + 1;
	log.warn("connectors", `background fingerprint of ${bookId} failed (${attempts}):`, code);
	await save({ ...s, failed: { ...s.failed, [bookId]: { attempts, code, at: Date.now() } } });
}

async function sendBatch(bookIds: string[]): Promise<boolean> {
	try {
		await pushSync();
	} catch (err) {
		// The fingerprints stay on the books and go with the next push.
		log.warn("connectors", "fingerprint batch not sent:", err);
		return false;
	}
	// Refetching every mounted book list mid-scroll stalled the library (LESE-425):
	// lists refresh when next shown, only these books' own views at once.
	void queryClient.invalidateQueries({ queryKey: bookKeys.all, refetchType: "none" });
	for (const id of bookIds)
		void queryClient.invalidateQueries({
			queryKey: bookKeys.detail(id),
			predicate: (query) => !isBookPayloadKey(query.queryKey),
		});
	void queryClient.invalidateQueries({ queryKey: socialKeys.collectionReadAll });
	return true;
}

/** This library's new fingerprints may match places of lists shared with it. */
async function linkSharedCopiesSoon(): Promise<void> {
	const { scheduleSharedCopyLinks } = await import("../social/collection-shares");
	scheduleSharedCopyLinks();
}

/**
 * Fingerprints the own books read from the user's storage in the background
 * until the returned stop, so friends' copies match them by their files'
 * sha256 without anyone waiting on a read. On a phone it reads only on Wi-Fi
 * while the app is open; in the browser only the books a list was shared with.
 */
export function startFingerprintQueue(): () => void {
	if (stopListening) return stopListening;
	const handles: Promise<PluginListenerHandle>[] = [];
	const leave = () => {
		awayTrips++;
		abortReads();
	};
	const onVisibility = () => {
		if (document.visibilityState === "hidden") leave();
		else kickFingerprintQueue();
	};
	document.addEventListener("visibilitychange", onVisibility);
	if (Capacitor.isNativePlatform()) {
		handles.push(
			CapacitorApp.addListener("appStateChange", ({ isActive }) => {
				if (isActive) kickFingerprintQueue();
				else leave();
			}),
			Network.addListener("networkStatusChange", (status) => {
				if (status.connectionType === "wifi") kickFingerprintQueue();
				else abortReads();
			}),
		);
	}
	const stop = () => {
		document.removeEventListener("visibilitychange", onVisibility);
		for (const handle of handles) void handle.then((h) => h.remove());
		if (stopListening === stop) stopListening = null;
		abortReads();
	};
	stopListening = stop;
	kickFingerprintQueue();
	return stop;
}

export function _resetFingerprintQueueForTests(): void {
	stopListening?.();
	stopListening = null;
	state = null;
	holds = 0;
	awayTrips = 0;
	pass = null;
	passAgain = false;
	reading.clear();
	unreachableConnections.clear();
}

export async function _fingerprintQueueSettledForTests(): Promise<void> {
	while (pass) await pass;
}
