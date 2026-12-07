import { describe, expect, it } from "vitest";
import { fileSyncState } from "../file-sync-state";

const base = {
	isLoggedIn: true,
	isOnline: true,
	bytes: 180,
	view: null,
	syncedBytes: false as number | false | null,
	space: { usedBytes: 180, quotaBytes: 500 },
};
const uploading = { phase: "uploading", bytes: 180, sentBytes: 63 } as const;
const failed = { phase: "failed", bytes: 180, reason: "The server is not answering." } as const;
const refused = {
	phase: "refused",
	bytes: 180,
	refusal: { needed: 180, free: 45, quota: 500 },
} as const;

describe("fileSyncState", () => {
	it("reads off with the space when the server holds no copy", () => {
		expect(fileSyncState(base)).toEqual({ kind: "off", bytes: 180, space: base.space });
	});

	it("takes Synced and its size from the server's list", () => {
		expect(fileSyncState({ ...base, syncedBytes: 190 })).toEqual({ kind: "synced", bytes: 190 });
	});

	it("waits for the list and for the file's size before it offers the switch", () => {
		expect(fileSyncState({ ...base, syncedBytes: null })).toEqual({ kind: "unknown", bytes: 180 });
		expect(fileSyncState({ ...base, bytes: null })).toEqual({ kind: "unknown", bytes: null });
	});

	it("says so when the file cannot be read, or the list did not answer, instead of checking forever", () => {
		expect(fileSyncState({ ...base, bytes: "unreadable" })).toEqual({ kind: "unreadable" });
		expect(fileSyncState({ ...base, syncedBytes: null, listFailed: true })).toEqual({
			kind: "no-list",
			bytes: 180,
		});
		expect(fileSyncState({ ...base, syncedBytes: 190, listFailed: true }).kind).toBe("synced");
	});

	it("asks to sign in before anything else", () => {
		expect(fileSyncState({ ...base, isLoggedIn: false, view: uploading })).toEqual({
			kind: "signed-out",
		});
	});

	it("shows an upload under way with its progress", () => {
		expect(fileSyncState({ ...base, view: uploading })).toEqual({
			kind: "uploading",
			bytes: 180,
			sentBytes: 63,
		});
	});

	it("keeps a run's progress even once the server's list holds the file", () => {
		expect(fileSyncState({ ...base, view: uploading, syncedBytes: 180 }).kind).toBe("uploading");
	});

	it("reads paused, without a connection, while offline", () => {
		expect(fileSyncState({ ...base, isOnline: false, view: uploading })).toEqual({
			kind: "paused",
			bytes: 180,
			sentBytes: 63,
			offline: true,
		});
	});

	it("tells a broken-off connection from being offline", () => {
		const view = { phase: "paused", bytes: 180, sentBytes: 63, offline: false } as const;
		expect(fileSyncState({ ...base, view })).toMatchObject({ kind: "paused", offline: false });
		expect(fileSyncState({ ...base, isOnline: false, view })).toMatchObject({ offline: true });
	});

	it("keeps preparing while offline: hashing needs no connection", () => {
		const view = { phase: "preparing", bytes: 180, share: 0.4 } as const;
		expect(fileSyncState({ ...base, isOnline: false, view })).toEqual({
			kind: "preparing",
			bytes: 180,
			share: 0.4,
		});
	});

	it("shows a failure and a refusal while the server holds no copy", () => {
		expect(fileSyncState({ ...base, view: failed })).toEqual({
			kind: "failed",
			reason: failed.reason,
		});
		expect(fileSyncState({ ...base, view: refused })).toEqual({
			kind: "refused",
			bytes: 180,
			refusal: refused.refusal,
		});
	});

	it("lets the server's list beat a stale failure, refusal or stored view", () => {
		for (const view of [failed, refused, { phase: "stored", bytes: 180 } as const]) {
			expect(fileSyncState({ ...base, view, syncedBytes: 190 })).toEqual({
				kind: "synced",
				bytes: 190,
			});
		}
	});

	it("shows Synced once this run stored the file, before any list has answered", () => {
		expect(
			fileSyncState({ ...base, syncedBytes: null, view: { phase: "stored", bytes: 180 } }),
		).toEqual({ kind: "synced", bytes: 180 });
	});
});
