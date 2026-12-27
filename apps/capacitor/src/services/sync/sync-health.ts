import { Preferences } from "@capacitor/preferences";
import { useSyncExternalStore } from "react";
import { isNetworkError, noAnswerMessage } from "../../utils/network-error";
import { isOnlineNow } from "../../utils/reconnect";
import { ServerOlderError } from "./server-older";

export const LAST_SYNCED_KEY = "sync_last_synced";

export type SyncHealth = {
	/** Sync runs that failed in a row since the last one that reached the server. */
	failures: number;
	lastError: string | null;
	lastSyncedAt: number | null;
	/** The library line was dismissed; it stays away until the next good sync. */
	isDismissed: boolean;
};

/** Past this without a good sync, one failed sync is enough to say so. */
export const STALE_AFTER_MS = 30 * 60_000;
export const FAILURES_TO_WARN = 3;

const EMPTY: SyncHealth = { failures: 0, lastError: null, lastSyncedAt: null, isDismissed: false };

let health: SyncHealth = EMPTY;
let isLoaded = false;
/** Bumped on clear, so a read started for the previous account lands nowhere. */
let generation = 0;
const listeners = new Set<() => void>();

function update(next: Partial<SyncHealth>): void {
	health = { ...health, ...next };
	for (const listener of listeners) listener();
}

function load(): void {
	if (isLoaded) return;
	isLoaded = true;
	const startedIn = generation;
	void getLastSynced().then((at) => {
		if (at !== null && startedIn === generation && health.lastSyncedAt === null) {
			update({ lastSyncedAt: at });
		}
	});
}

export async function getLastSynced(): Promise<number | null> {
	const { value } = await Preferences.get({ key: LAST_SYNCED_KEY });
	return value ? Number(value) : null;
}

/** A sync request the server answered with an error status; its message keeps the body for the log. */
export class SyncRequestError extends Error {
	constructor(
		readonly status: number,
		text: string,
	) {
		super(`Sync failed (${status}): ${text}`);
		this.name = "SyncRequestError";
	}
}

export function syncErrorText(err: unknown): string {
	// A timed-out request is a DOMException, not the TypeError fetch throws.
	const isTimeout =
		err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
	if (isNetworkError(err) || isTimeout) return noAnswerMessage();
	if (err instanceof SyncRequestError) {
		return `Lesefluss couldn't sync (error ${err.status}). Try again later.`;
	}
	if (err instanceof Error && err.message) return err.message.slice(0, 200);
	return "Sync failed.";
}

/**
 * Offline is not a failure the user needs to hear about, and an older server
 * has its own notice.
 */
export function recordSyncFailure(err: unknown): void {
	if (err instanceof ServerOlderError || !isOnlineNow()) return;
	update({ failures: health.failures + 1, lastError: syncErrorText(err) });
}

export async function recordSyncSuccess(at: number = Date.now()): Promise<void> {
	isLoaded = true;
	update({ ...EMPTY, lastSyncedAt: at });
	await Preferences.set({ key: LAST_SYNCED_KEY, value: String(at) });
}

export function dismissSyncFailing(): void {
	update({ isDismissed: true });
}

export async function clearSyncHealth(): Promise<void> {
	isLoaded = true;
	generation++;
	update(EMPTY);
	await Preferences.remove({ key: LAST_SYNCED_KEY });
}

/** Whether syncing has been failing long enough, or often enough, to tell the user. */
export function isSyncFailing(state: SyncHealth, now: number): boolean {
	if (state.failures === 0) return false;
	if (state.failures >= FAILURES_TO_WARN) return true;
	return state.lastSyncedAt === null || now - state.lastSyncedAt > STALE_AFTER_MS;
}

function subscribe(listener: () => void): () => void {
	load();
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getSyncHealth(): SyncHealth {
	return health;
}

export function useSyncHealth(): SyncHealth {
	return useSyncExternalStore(
		subscribe,
		() => health,
		() => health,
	);
}

export function _resetSyncHealthForTests(): void {
	isLoaded = false;
	generation++;
	health = EMPTY;
}
