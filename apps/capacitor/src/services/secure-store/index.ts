import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { secureClear, secureGet, secureRemove, secureSet } from "../connectors/secure-store";
import { type DesktopSecrets, getDesktopBridge } from "../desktop";
import { reportEvent } from "../telemetry";

const SYNC_SECRETS = ["sync_token", "sync_auth_verifier", "sync_pending_sign_out"] as const;

/**
 * Mirrors isSecretKey in apps/desktop/src/main/secret-keys.ts, which refuses any
 * other key; a connector id there is 1-64 characters of [A-Za-z0-9_-].
 */
export type SecretKey = (typeof SYNC_SECRETS)[number] | `connector-secret:${string}`;

export type SecretStore = {
	get(key: SecretKey): Promise<string | null>;
	/** Throws {@link SecretStorageUnavailableError} when it cannot store the value encrypted. */
	set(key: SecretKey, value: string): Promise<void>;
	remove(key: SecretKey): Promise<void>;
	/** Removes every secret: sign-in, pending sign-outs and connector passwords. */
	clear(): Promise<void>;
};

export const KEYRING_MISSING_MESSAGE =
	"Can't keep your sign-in safe on this computer: no keyring found. Install GNOME Keyring or KWallet, restart Lesefluss, then sign in again.";

export const DEVICE_STORE_FAILED_MESSAGE =
	"Can't keep your sign-in safe on this device: its secure storage is not working. Restart Lesefluss, then sign in again.";

export class SecretStorageUnavailableError extends Error {
	constructor(message = KEYRING_MISSING_MESSAGE) {
		super(message);
		this.name = "SecretStorageUnavailableError";
	}
}

const isSecretName = (key: string) =>
	(SYNC_SECRETS as readonly string[]).includes(key) || key.startsWith("connector-secret:");

function desktopStore(secrets: DesktopSecrets): SecretStore {
	return {
		get: (key) => secrets.get(key),
		async set(key, value) {
			try {
				await secrets.set(key, value);
			} catch (err) {
				// An error crosses IPC as "Error invoking remote method '…': Error: E_NO_KEYRING".
				if (err instanceof Error && err.message.includes("E_NO_KEYRING")) {
					throw new SecretStorageUnavailableError();
				}
				throw err;
			}
		},
		remove: (key) => secrets.remove(key),
		clear: () => secrets.clear(),
	};
}

async function removePreferenceSecrets(): Promise<void> {
	const { keys } = await Preferences.keys();
	for (const key of keys.filter(isSecretName)) await Preferences.remove({ key });
}

// The web build signs in with a cookie and never stores a token; a dev browser keeps it here.
const preferencesStore: SecretStore = {
	async get(key) {
		return (await Preferences.get({ key })).value;
	},
	async set(key, value) {
		await Preferences.set({ key, value });
	},
	async remove(key) {
		await Preferences.remove({ key });
	},
	clear: () => removePreferenceSecrets(),
};

function failureReason(err: unknown): string {
	const code = (err as { code?: unknown } | null)?.code;
	if (typeof code === "string") return code;
	return err instanceof Error ? err.name : "unknown";
}

/**
 * Installs before the Keystore store kept these in Preferences. Each copy leaves
 * Preferences only once the store reads it back; until then reads fall back to it,
 * so a failed move never signs anyone out.
 */
async function moveLegacySecrets(): Promise<void> {
	for (const key of SYNC_SECRETS) {
		try {
			const { value: plain } = await Preferences.get({ key });
			if (plain === null) continue;
			if ((await secureGet(key)) !== plain) {
				await secureSet(key, plain);
				if ((await secureGet(key)) !== plain)
					throw Object.assign(new Error("read back differs"), { code: "READ_BACK_MISMATCH" });
			}
			await Preferences.remove({ key });
		} catch (err) {
			reportEvent("secret_store_move_failed", {
				message: failureReason(err),
				extra: { key },
			});
		}
	}
}

/** Key names (never values) whose Keystore delete failed; they read as gone until removed. */
const LEFTOVERS_KEY = "secret_store_leftovers";

async function loadLeftovers(): Promise<Set<string>> {
	try {
		const { value } = await Preferences.get({ key: LEFTOVERS_KEY });
		const keys: unknown = value ? JSON.parse(value) : [];
		return new Set(Array.isArray(keys) ? keys.filter((k) => typeof k === "string") : []);
	} catch {
		return new Set();
	}
}

async function saveLeftovers(leftovers: Set<string>): Promise<void> {
	if (leftovers.size === 0) await Preferences.remove({ key: LEFTOVERS_KEY });
	else await Preferences.set({ key: LEFTOVERS_KEY, value: JSON.stringify([...leftovers]) });
}

async function removeLeftovers(leftovers: Set<string>): Promise<void> {
	for (const key of [...leftovers]) {
		try {
			await secureRemove(key as SecretKey);
			leftovers.delete(key);
		} catch (err) {
			reportEvent("secret_store_remove_failed", { message: failureReason(err), extra: { key } });
		}
	}
	await saveLeftovers(leftovers);
}

/**
 * Keystore-backed (SecureStorePlugin.java). Calls run one at a time so the move
 * cannot write a token back that a sign-out just removed. A failed delete never
 * stops a sign-out: the key reads as gone and the next start deletes it.
 */
function androidStore(): SecretStore {
	let leftovers = new Set<string>();
	let queue: Promise<unknown> = moveLegacySecrets().then(async () => {
		leftovers = await loadLeftovers();
		await removeLeftovers(leftovers).catch((err) =>
			reportEvent("secret_store_remove_failed", { message: failureReason(err) }),
		);
	});
	const serial = <T>(step: () => Promise<T>): Promise<T> => {
		const next = queue.then(step);
		queue = next.catch(() => {});
		return next;
	};
	return {
		get: (key) =>
			serial(async () => {
				if (leftovers.has(key)) return null;
				return (await secureGet(key)) ?? (await Preferences.get({ key })).value;
			}),
		set: (key, value) =>
			serial(async () => {
				try {
					await secureSet(key, value);
				} catch {
					throw new SecretStorageUnavailableError(DEVICE_STORE_FAILED_MESSAGE);
				}
				await Preferences.remove({ key });
				if (leftovers.delete(key)) await saveLeftovers(leftovers);
			}),
		remove: (key) =>
			serial(async () => {
				try {
					await secureRemove(key);
				} catch (err) {
					leftovers.add(key);
					await saveLeftovers(leftovers);
					reportEvent("secret_store_remove_failed", {
						message: failureReason(err),
						extra: { key },
					});
				} finally {
					await Preferences.remove({ key });
				}
			}),
		clear: () =>
			serial(async () => {
				try {
					await secureClear();
				} finally {
					await removePreferenceSecrets();
				}
			}),
	};
}

let android: SecretStore | null = null;

export function getSecretStore(): SecretStore {
	const bridge = getDesktopBridge();
	if (bridge) return desktopStore(bridge.secrets);
	if (Capacitor.getPlatform() === "android") {
		android ??= androidStore();
		return android;
	}
	return preferencesStore;
}
