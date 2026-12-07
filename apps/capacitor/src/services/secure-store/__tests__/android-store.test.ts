import { beforeEach, describe, expect, it, vi } from "vitest";

const preferences = new Map<string, string>();
const keystore = new Map<string, string>();
const keystoreState = vi.hoisted(() => ({ failSet: false, unreadable: false, failRemove: false }));
const reported = vi.hoisted(() => [] as { type: string; opts: unknown }[]);

vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "android" } }));
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: preferences.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => void preferences.set(key, value),
		remove: async ({ key }: { key: string }) => void preferences.delete(key),
		keys: async () => ({ keys: [...preferences.keys()] }),
	},
}));
vi.mock("../../connectors/secure-store", () => ({
	secureGet: async (key: string) => {
		// SecureStorePlugin answers null for an entry it cannot decrypt.
		return keystoreState.unreadable ? null : (keystore.get(key) ?? null);
	},
	secureSet: async (key: string, value: string) => {
		if (keystoreState.failSet)
			throw Object.assign(new Error("Could not store the entry"), { code: "STORE_FAILED" });
		keystore.set(key, value);
	},
	secureRemove: async (key: string) => {
		if (keystoreState.failRemove)
			throw Object.assign(new Error("Could not delete the entry"), { code: "DELETE_FAILED" });
		keystore.delete(key);
	},
	secureClear: async () => keystore.clear(),
}));
vi.mock("../../desktop", () => ({ getDesktopBridge: () => null }));
vi.mock("../../telemetry", () => ({
	reportEvent: (type: string, opts: unknown) => {
		reported.push({ type, opts });
		return true;
	},
}));

const TOKEN = "session-token-0123456789abcdef";

/** A fresh module is a fresh app start: the move runs on the store's first use. */
async function startApp() {
	vi.resetModules();
	const { getSecretStore } = await import("../index");
	return getSecretStore();
}

beforeEach(() => {
	preferences.clear();
	keystore.clear();
	keystoreState.failSet = false;
	keystoreState.unreadable = false;
	keystoreState.failRemove = false;
	reported.length = 0;
});

describe("secret store on Android", () => {
	it("keeps a new sign-in in the Keystore store and never in Preferences", async () => {
		const store = await startApp();
		await store.set("sync_token", TOKEN);
		expect(keystore.get("sync_token")).toBe(TOKEN);
		expect(preferences.has("sync_token")).toBe(false);
		expect(await store.get("sync_token")).toBe(TOKEN);
	});

	it("moves a token an older install kept in Preferences on the next start, still signed in", async () => {
		preferences.set("sync_token", TOKEN);
		preferences.set("sync_user_email", "reader@example.com");
		const store = await startApp();
		expect(await store.get("sync_token")).toBe(TOKEN);
		expect(keystore.get("sync_token")).toBe(TOKEN);
		expect(preferences.has("sync_token")).toBe(false);
		expect(preferences.get("sync_user_email")).toBe("reader@example.com");
		expect(reported).toEqual([]);
	});

	it("keeps the user signed in when the Keystore store fails, reports it without the token and moves it on a later start", async () => {
		preferences.set("sync_token", TOKEN);
		keystoreState.failSet = true;
		const first = await startApp();
		expect(await first.get("sync_token")).toBe(TOKEN);
		expect(preferences.get("sync_token")).toBe(TOKEN);
		expect(reported.map((r) => r.type)).toEqual(["secret_store_move_failed"]);
		expect(JSON.stringify(reported)).not.toContain(TOKEN.slice(0, 8));
		expect(JSON.stringify(reported)).toContain("STORE_FAILED");

		keystoreState.failSet = false;
		const later = await startApp();
		expect(await later.get("sync_token")).toBe(TOKEN);
		expect(keystore.get("sync_token")).toBe(TOKEN);
		expect(preferences.has("sync_token")).toBe(false);
	});

	it("leaves the plain copy in place when the stored value does not read back", async () => {
		preferences.set("sync_token", TOKEN);
		keystoreState.unreadable = true;
		const store = await startApp();
		expect(await store.get("sync_token")).toBe(TOKEN);
		expect(preferences.get("sync_token")).toBe(TOKEN);
		expect(reported.map((r) => r.type)).toEqual(["secret_store_move_failed"]);
		expect(JSON.stringify(reported)).toContain("READ_BACK_MISMATCH");
		expect(JSON.stringify(reported)).not.toContain(TOKEN.slice(0, 8));
	});

	it("drops a leftover plain copy once the Keystore store already holds the token", async () => {
		keystore.set("sync_token", TOKEN);
		preferences.set("sync_token", TOKEN);
		const store = await startApp();
		expect(await store.get("sync_token")).toBe(TOKEN);
		expect(preferences.has("sync_token")).toBe(false);
	});

	it("replaces a stale Keystore token with the one an older version signed in with", async () => {
		keystore.set("sync_token", "stale-token");
		preferences.set("sync_token", TOKEN);
		const store = await startApp();
		expect(await store.get("sync_token")).toBe(TOKEN);
		expect(keystore.get("sync_token")).toBe(TOKEN);
		expect(preferences.has("sync_token")).toBe(false);
	});

	it("does not bring back a token a sign-out removed before the move finished", async () => {
		preferences.set("sync_token", TOKEN);
		const store = await startApp();
		await store.remove("sync_token");
		expect(keystore.has("sync_token")).toBe(false);
		expect(preferences.has("sync_token")).toBe(false);
		expect(await store.get("sync_token")).toBeNull();
	});

	it("removes the token from the Keystore store and Preferences on sign-out", async () => {
		preferences.set("sync_token", TOKEN);
		keystoreState.failSet = true;
		const store = await startApp();
		keystore.set("sync_token", TOKEN);
		await store.remove("sync_token");
		expect(keystore.has("sync_token")).toBe(false);
		expect(preferences.has("sync_token")).toBe(false);
		expect(await store.get("sync_token")).toBeNull();
	});

	it("signs out when the Keystore delete fails, reports it without the token and deletes the leftover on the next start", async () => {
		const store = await startApp();
		await store.set("sync_token", TOKEN);
		keystoreState.failRemove = true;
		await expect(store.remove("sync_token")).resolves.toBeUndefined();
		expect(await store.get("sync_token")).toBeNull();
		expect(reported.map((r) => r.type)).toEqual(["secret_store_remove_failed"]);
		expect(JSON.stringify(reported)).toContain("DELETE_FAILED");
		expect(JSON.stringify(reported)).not.toContain(TOKEN.slice(0, 8));
		expect(keystore.get("sync_token")).toBe(TOKEN);

		const stillFailing = await startApp();
		expect(await stillFailing.get("sync_token")).toBeNull();

		keystoreState.failRemove = false;
		const later = await startApp();
		expect(await later.get("sync_token")).toBeNull();
		expect(keystore.has("sync_token")).toBe(false);
		expect(preferences.has("secret_store_leftovers")).toBe(false);
	});

	it("keeps a new sign-in after a failed delete of the old one", async () => {
		const store = await startApp();
		await store.set("sync_token", "old-token");
		keystoreState.failRemove = true;
		await store.remove("sync_token");
		await store.set("sync_token", TOKEN);
		expect(await store.get("sync_token")).toBe(TOKEN);
		const later = await startApp();
		expect(await later.get("sync_token")).toBe(TOKEN);
	});

	it("refuses a new sign-in it cannot store safely instead of keeping it in Preferences", async () => {
		const store = await startApp();
		keystoreState.failSet = true;
		const { SecretStorageUnavailableError } = await import("../index");
		await expect(store.set("sync_token", TOKEN)).rejects.toBeInstanceOf(
			SecretStorageUnavailableError,
		);
		expect(preferences.has("sync_token")).toBe(false);
	});

	it("clears both stores and leaves the other preferences", async () => {
		preferences.set("sync_auth_verifier", "verifier");
		preferences.set("sync_user_email", "reader@example.com");
		keystore.set("sync_token", TOKEN);
		keystoreState.failSet = true;
		const store = await startApp();
		await store.clear();
		expect(keystore.size).toBe(0);
		expect([...preferences.keys()]).toEqual(["sync_user_email"]);
	});
});
