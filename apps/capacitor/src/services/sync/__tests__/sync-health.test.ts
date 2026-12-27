import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			store.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			store.delete(key);
		},
	},
}));
const network = vi.hoisted(() => ({ isOnline: true }));
vi.mock("../../../utils/reconnect", () => ({ isOnlineNow: () => network.isOnline }));

const {
	_resetSyncHealthForTests,
	getSyncHealth,
	isSyncFailing,
	recordSyncFailure,
	recordSyncSuccess,
	STALE_AFTER_MS,
	SyncRequestError,
} = await import("../sync-health");
const { ServerOlderError } = await import("../server-older");

const NOW = Date.UTC(2026, 11, 20, 12);
const failed = (failures: number, lastSyncedAt: number | null) => ({
	failures,
	lastError: "x",
	lastSyncedAt,
	isDismissed: false,
});

beforeEach(() => {
	store.clear();
	network.isOnline = true;
	_resetSyncHealthForTests();
});

describe("isSyncFailing (LESE-422)", () => {
	it("is quiet while the last sync went through", () => {
		expect(isSyncFailing(failed(0, null), NOW)).toBe(false);
	});

	it("warns after one failure once the last good sync is over 30 min old, or there was none", () => {
		expect(isSyncFailing(failed(1, NOW - STALE_AFTER_MS - 1), NOW)).toBe(true);
		expect(isSyncFailing(failed(1, null), NOW)).toBe(true);
		expect(isSyncFailing(failed(2, NOW - 60_000), NOW)).toBe(false);
	});

	it("warns after three failures in a row however recent the last good sync", () => {
		expect(isSyncFailing(failed(3, NOW - 60_000), NOW)).toBe(true);
	});
});

describe("recording syncs", () => {
	it("counts failures in a row with a readable error, and a good sync clears them", async () => {
		recordSyncFailure(new TypeError("Failed to fetch"));
		recordSyncFailure(new SyncRequestError(500, "<html>boom</html>"));
		expect(getSyncHealth()).toMatchObject({
			failures: 2,
			lastError: "Lesefluss couldn't sync (error 500). Try again later.",
		});
		recordSyncFailure(new TypeError("Failed to fetch"));
		expect(getSyncHealth().lastError).toBe("Couldn't reach Lesefluss. Try again later.");
		await recordSyncSuccess(NOW);
		expect(getSyncHealth()).toEqual({
			failures: 0,
			lastError: null,
			lastSyncedAt: NOW,
			isDismissed: false,
		});
		expect(store.get("sync_last_synced")).toBe(String(NOW));
	});

	it("does not count a failure while offline, nor an older server, which has its own notice", () => {
		network.isOnline = false;
		recordSyncFailure(new TypeError("Failed to fetch"));
		network.isOnline = true;
		recordSyncFailure(new ServerOlderError());
		expect(getSyncHealth().failures).toBe(0);
	});

	it("forgets the account's last sync on sign-out", async () => {
		store.set("sync_last_synced", String(NOW));
		const { getLastSynced, clearSyncHealth } = await import("../sync-health");
		expect(await getLastSynced()).toBe(NOW);
		await clearSyncHealth();
		expect(store.has("sync_last_synced")).toBe(false);
		expect(getSyncHealth().lastSyncedAt).toBeNull();
	});

	it("names a timed-out sync as unreachable", () => {
		recordSyncFailure(new DOMException("signal timed out", "TimeoutError"));
		expect(getSyncHealth().lastError).toBe("Couldn't reach Lesefluss. Try again later.");
	});
});
