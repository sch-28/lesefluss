import type { SpaceRefusal, UploadView } from "../../services/sync/original-upload";

export type FileSyncState =
	| { kind: "signed-out" }
	| { kind: "unknown"; bytes: number | null }
	| { kind: "unreadable" }
	| { kind: "no-list"; bytes: number | null }
	| { kind: "off"; bytes: number; space: Space | null }
	| { kind: "preparing"; bytes: number; share: number }
	| { kind: "uploading"; bytes: number; sentBytes: number }
	| { kind: "paused"; bytes: number; sentBytes: number; offline: boolean }
	| { kind: "synced"; bytes: number }
	| { kind: "refused"; bytes: number; refusal: SpaceRefusal }
	| { kind: "failed"; reason: string };

export type Space = { usedBytes: number; quotaBytes: number };

/**
 * One state for the book's file against Lesefluss cloud. The server's list is the truth for
 * Synced; this device's open upload only adds what happens before that.
 */
export function fileSyncState({
	isLoggedIn,
	isOnline,
	bytes,
	view,
	syncedBytes,
	listFailed = false,
	space,
}: {
	isLoggedIn: boolean;
	isOnline: boolean;
	/** The file's size on this device; null until it is read. */
	bytes: number | null | "unreadable";
	view: UploadView | null;
	/** The size the server holds, false when it holds none, null while no list has answered. */
	syncedBytes: number | false | null;
	/** The list did not answer; with no list held, the row cannot tell Synced from off. */
	listFailed?: boolean;
	space: Space | null;
}): FileSyncState {
	if (!isLoggedIn) return { kind: "signed-out" };
	if (typeof syncedBytes === "number" && !isUploading(view)) {
		return { kind: "synced", bytes: syncedBytes };
	}
	if (view) {
		switch (view.phase) {
			case "failed":
				return { kind: "failed", reason: view.reason };
			case "refused":
				return { kind: "refused", bytes: view.bytes, refusal: view.refusal };
			case "stored":
				return { kind: "synced", bytes: view.bytes };
			case "preparing":
				return { kind: "preparing", bytes: view.bytes, share: view.share };
			case "uploading":
				return isOnline
					? { kind: "uploading", bytes: view.bytes, sentBytes: view.sentBytes }
					: { kind: "paused", bytes: view.bytes, sentBytes: view.sentBytes, offline: true };
			case "paused":
				return {
					kind: "paused",
					bytes: view.bytes,
					sentBytes: view.sentBytes,
					offline: view.offline || !isOnline,
				};
		}
	}
	if (bytes === "unreadable") return { kind: "unreadable" };
	if (syncedBytes === null && listFailed) return { kind: "no-list", bytes };
	if (syncedBytes === null || bytes === null) return { kind: "unknown", bytes };
	return syncedBytes === false ? { kind: "off", bytes, space } : { kind: "synced", bytes };
}

/** A run under way keeps its progress even when another device stored the file meanwhile: it ends with "have". */
function isUploading(view: UploadView | null): boolean {
	return view?.phase === "preparing" || view?.phase === "uploading" || view?.phase === "paused";
}
