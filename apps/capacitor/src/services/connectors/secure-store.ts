import { Capacitor, registerPlugin } from "@capacitor/core";

type SecureStorePlugin = {
	set(options: { key: string; value: string }): Promise<void>;
	get(options: { key: string }): Promise<{ value: string | null }>;
	remove(options: { key: string }): Promise<void>;
	clear(): Promise<void>;
};

/**
 * In memory only: a dev browser and the tests keep nothing across a reload,
 * so a connection there shows as "not connected here" after one.
 */
function memoryStore(): SecureStorePlugin {
	const values = new Map<string, string>();
	return {
		set: async ({ key, value }) => {
			values.set(key, value);
		},
		get: async ({ key }) => ({ value: values.get(key) ?? null }),
		remove: async ({ key }) => {
			values.delete(key);
		},
		clear: async () => {
			values.clear();
		},
	};
}

const IS_ANDROID = Capacitor.getPlatform() === "android";

/**
 * Android keeps values encrypted under a Keystore key (SecureStorePlugin.java).
 * The web build has no store a key would be safe in, so it has none.
 */
export const SECURE_STORE_AVAILABLE =
	IS_ANDROID || (import.meta.env.DEV && import.meta.env.VITE_WEB_BUILD !== "true");

const store: SecureStorePlugin | null = IS_ANDROID
	? registerPlugin<SecureStorePlugin>("SecureStore")
	: SECURE_STORE_AVAILABLE
		? memoryStore()
		: null;

function requireStore(): SecureStorePlugin {
	if (!store) throw new Error("No secure storage on this device");
	return store;
}

export async function secureSet(key: string, value: string): Promise<void> {
	await requireStore().set({ key, value });
}

export async function secureGet(key: string): Promise<string | null> {
	if (!store) return null;
	const { value } = await store.get({ key });
	return value;
}

export async function secureRemove(key: string): Promise<void> {
	if (!store) return;
	await store.remove({ key });
}

export async function secureClear(): Promise<void> {
	if (!store) return;
	await store.clear();
}
