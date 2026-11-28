import { beforeEach, describe, expect, it, vi } from "vitest";

const preferenceStore = new Map<string, string>();
const bridge = vi.hoisted(() => ({ current: null as null | { secrets: Record<string, unknown> } }));

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
		keys: vi.fn(async () => ({ keys: [...preferenceStore.keys()] })),
	},
}));
vi.mock("../../desktop", () => ({ getDesktopBridge: () => bridge.current }));

import { getSecretStore, KEYRING_MISSING_MESSAGE, SecretStorageUnavailableError } from "../index";

beforeEach(() => {
	preferenceStore.clear();
	bridge.current = null;
});

describe("secret store on the desktop", () => {
	it("goes through the bridge and never through Preferences", async () => {
		const kept = new Map<string, string>();
		bridge.current = {
			secrets: {
				get: async (key: string) => kept.get(key) ?? null,
				set: async (key: string, value: string) => void kept.set(key, value),
				remove: async (key: string) => void kept.delete(key),
				clear: async () => kept.clear(),
			},
		};
		const store = getSecretStore();
		await store.set("sync_token", "tok");
		expect(await store.get("sync_token")).toBe("tok");
		expect(preferenceStore.size).toBe(0);
		await store.clear();
		expect(kept.size).toBe(0);
	});

	it("turns the shell's E_NO_KEYRING into the install-a-keyring error", async () => {
		bridge.current = {
			secrets: {
				set: async () => {
					throw new Error("Error invoking remote method 'secrets:set': Error: E_NO_KEYRING");
				},
			},
		};
		const failure = getSecretStore().set("sync_token", "tok");
		await expect(failure).rejects.toBeInstanceOf(SecretStorageUnavailableError);
		await expect(failure).rejects.toThrow(KEYRING_MISSING_MESSAGE);
		expect(KEYRING_MISSING_MESSAGE).toMatch(/keyring/i);
	});

	it("passes any other failure through unchanged", async () => {
		bridge.current = {
			secrets: {
				set: async () => {
					throw new Error("disk full");
				},
			},
		};
		await expect(getSecretStore().set("sync_token", "tok")).rejects.toThrow("disk full");
	});
});

describe("secret store without the desktop shell", () => {
	it("keeps secrets in Preferences and clears only the secret keys", async () => {
		const store = getSecretStore();
		await store.set("sync_token", "tok");
		await store.set("connector-secret:abc", "pw");
		preferenceStore.set("sync_user_email", "reader@example.com");
		expect(preferenceStore.get("sync_token")).toBe("tok");
		await store.clear();
		expect([...preferenceStore.keys()]).toEqual(["sync_user_email"]);
	});
});
