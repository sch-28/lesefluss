import { Preferences } from "@capacitor/preferences";
import { type DesktopSecrets, getDesktopBridge } from "../desktop";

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

export class SecretStorageUnavailableError extends Error {
	constructor() {
		super(KEYRING_MISSING_MESSAGE);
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

// Android keeps secrets in Preferences until LESE-270.1's Keystore-backed plugin
// lands; the web build signs in with a cookie and never stores a token.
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
	async clear() {
		const { keys } = await Preferences.keys();
		for (const key of keys.filter(isSecretName)) await Preferences.remove({ key });
	},
};

export function getSecretStore(): SecretStore {
	const bridge = getDesktopBridge();
	return bridge ? desktopStore(bridge.secrets) : preferencesStore;
}
