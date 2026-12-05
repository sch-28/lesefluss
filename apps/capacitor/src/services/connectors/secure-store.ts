import { Capacitor, registerPlugin } from "@capacitor/core";
import { getDesktopBridge } from "../desktop";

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
const IS_WEB_BUILD = import.meta.env.VITE_WEB_BUILD === "true";

/** The web build keeps keys for the tab only, unless the user chose to remember them on this browser. */
export const KEYS_STAY_IN_TAB = IS_WEB_BUILD && !IS_ANDROID;

const WEB_PREFIX = "lesefluss-key:";

type StorageArea = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** Storage can be blocked or throw (a private window, site data off): then nothing is kept past the tab. */
function areaOf(get: () => Storage): StorageArea | null {
	try {
		return get();
	} catch {
		return null;
	}
}

/**
 * The tab's keys in sessionStorage, which the browser drops with the tab;
 * remembered ones in localStorage too. A page that can run script can read
 * either, which is why the form nudges toward a read-only key.
 */
export function webStore(
	tab: StorageArea | null = areaOf(() => sessionStorage),
	kept: StorageArea | null = areaOf(() => localStorage),
): SecureStorePlugin & {
	setRemembered(key: string, value: string, remember: boolean): Promise<void>;
	isRemembered(key: string): Promise<boolean>;
} {
	const fallback = memoryStore();
	const at = (key: string) => `${WEB_PREFIX}${key}`;
	const keysIn = (area: StorageArea) =>
		Array.from({ length: area.length }, (_, i) => area.key(i)).filter(
			(name): name is string => !!name?.startsWith(WEB_PREFIX),
		);
	const setRemembered = async (key: string, value: string, remember: boolean) => {
		if (tab) tab.setItem(at(key), value);
		else await fallback.set({ key, value });
		if (remember && kept) kept.setItem(at(key), value);
		else kept?.removeItem(at(key));
	};
	return {
		set: ({ key, value }) => setRemembered(key, value, false),
		setRemembered,
		isRemembered: async (key) => kept?.getItem(at(key)) != null,
		get: async ({ key }) => ({
			value: tab?.getItem(at(key)) ?? kept?.getItem(at(key)) ?? (await fallback.get({ key })).value,
		}),
		remove: async ({ key }) => {
			tab?.removeItem(at(key));
			kept?.removeItem(at(key));
			await fallback.remove({ key });
		},
		clear: async () => {
			for (const area of [tab, kept]) {
				if (area) for (const name of keysIn(area)) area.removeItem(name);
			}
			await fallback.clear();
		},
	};
}

const ENDED_AT = "lesefluss-keys-page-ended-at";
/** A reload starts again within this; a tab reopened later, duplicated or restored after a crash starts without the tab's keys. */
export const RELOAD_GRACE_MS = 30_000;

/**
 * sessionStorage outlives the tab: "reopen closed tab" restores it and a
 * duplicated tab copies it. A page leaving stamps the time; the next page
 * load keeps the tab's keys only after a stamp within RELOAD_GRACE_MS, or
 * when the browser discarded the tab to save memory. Remembered keys stay.
 */
export function dropKeysOfEndedTab(
	tab: StorageArea,
	{ now, wasDiscarded }: { now: number; wasDiscarded: boolean },
): void {
	const endedAt = Number(tab.getItem(ENDED_AT));
	tab.removeItem(ENDED_AT);
	if (wasDiscarded || (endedAt > 0 && now - endedAt <= RELOAD_GRACE_MS)) return;
	const names = Array.from({ length: tab.length }, (_, i) => tab.key(i)).filter(
		(name): name is string => !!name?.startsWith(WEB_PREFIX),
	);
	for (const name of names) tab.removeItem(name);
}

function guardTabKeys(tab: StorageArea): void {
	dropKeysOfEndedTab(tab, {
		now: Date.now(),
		wasDiscarded: (document as { wasDiscarded?: boolean }).wasDiscarded === true,
	});
	window.addEventListener("pagehide", () => tab.setItem(ENDED_AT, String(Date.now())));
	window.addEventListener("pageshow", (event) => {
		if (event.persisted) tab.removeItem(ENDED_AT);
	});
}

const IS_DESKTOP = getDesktopBridge() !== null;

/** Whether connections can keep their keys here at all; on the desktop the shell keeps them (connectors/secrets). */
export const SECURE_STORE_AVAILABLE =
	IS_ANDROID || IS_WEB_BUILD || IS_DESKTOP || import.meta.env.DEV;

/** The desktop shell never hands a connection's keys back to the page, so an edit there would save them empty. */
export const KEYS_READ_BACK = !IS_DESKTOP;

const web = KEYS_STAY_IN_TAB ? webStore() : null;
if (KEYS_STAY_IN_TAB) {
	const tab = areaOf(() => sessionStorage);
	if (tab) guardTabKeys(tab);
}

// Android keeps values encrypted under a Keystore key (SecureStorePlugin.java).
const store: SecureStorePlugin | null = IS_ANDROID
	? registerPlugin<SecureStorePlugin>("SecureStore")
	: (web ?? (import.meta.env.DEV && !IS_DESKTOP ? memoryStore() : null));

function requireStore(): SecureStorePlugin {
	if (!store) throw new Error("No secure storage on this device");
	return store;
}

/** `remember` matters on the web build only: there the keys outlive the tab only when it is set. */
export async function secureSet(
	key: string,
	value: string,
	{ remember = false }: { remember?: boolean } = {},
): Promise<void> {
	if (web) return web.setRemembered(key, value, remember);
	await requireStore().set({ key, value });
}

/** Whether the key outlives the tab on the web build; always true elsewhere. */
export async function secureRemembered(key: string): Promise<boolean> {
	return web ? web.isRemembered(key) : true;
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
	await getDesktopBridge()?.connectors?.clear();
	if (!store) return;
	await store.clear();
}
