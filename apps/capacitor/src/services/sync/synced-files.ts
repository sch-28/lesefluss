import type { OriginalListResponse, OriginalRemoveRequest } from "@lesefluss/core";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { saveSyncedFiles } from "./content-quota";

/** The account's stored original files and its quota, straight from the server. */
export async function getSyncedFiles(): Promise<OriginalListResponse> {
	const res = await authedFetch("/api/sync/originals/list");
	const list = (await res.json()) as OriginalListResponse;
	await saveSyncedFiles(list);
	return list;
}

/** Removes the server copy only: the book, its position and this device's file stay. A copy already gone counts as stopped. */
export async function stopSyncingFile(sha256: string): Promise<void> {
	const body: OriginalRemoveRequest = { sha256 };
	try {
		await authedFetch("/api/sync/originals/remove", { method: "POST", body: JSON.stringify(body) });
	} catch (error) {
		if (!(error instanceof AuthedFetchError && error.status === 404)) throw error;
	}
}
