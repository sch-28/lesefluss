import type { OriginalListResponse, OriginalRemoveRequest } from "@lesefluss/core";
import { AuthedFetchError, authedFetch, REQUEST_TIMEOUT_MS, withDeadline } from "../authed-fetch";
import { saveSyncedFiles } from "./content-quota";

/** The account's stored original files and its quota, straight from the server. */
export async function getSyncedFiles(): Promise<OriginalListResponse> {
	const res = await authedFetch("/api/sync/originals/list", {
		signal: withDeadline(undefined, REQUEST_TIMEOUT_MS),
	});
	const list = (await res.json()) as OriginalListResponse;
	await saveSyncedFiles(list);
	return list;
}

/**
 * Removes the server copy only: the book, its position and this device's file stay.
 * A copy already gone, or already being removed by another request (409), counts as stopped;
 * the refreshed list shows it again should that removal fail.
 */
export async function stopSyncingFile(sha256: string): Promise<void> {
	const body: OriginalRemoveRequest = { sha256 };
	try {
		await authedFetch("/api/sync/originals/remove", { method: "POST", body: JSON.stringify(body) });
	} catch (error) {
		if (!(error instanceof AuthedFetchError && (error.status === 404 || error.status === 409)))
			throw error;
	}
}

/**
 * Drops a reservation whose upload has not finished. A file the server has
 * stored stays ("stored"); a server that predates `onlyPending` ignores it,
 * which is why callers check the list first.
 */
export async function dropReservation(sha256: string): Promise<"dropped" | "stored"> {
	const body: OriginalRemoveRequest = { sha256, onlyPending: true };
	try {
		await authedFetch("/api/sync/originals/remove", { method: "POST", body: JSON.stringify(body) });
	} catch (error) {
		if (!(error instanceof AuthedFetchError)) throw error;
		const stored = (error.body as { stored?: unknown } | null)?.stored === true;
		if (error.status === 409 && stored) return "stored";
		if (error.status !== 404 && error.status !== 409) throw error;
	}
	return "dropped";
}
