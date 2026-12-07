// The only keys the renderer may keep in the secret store. Every one of them is a
// credential, so every one fails closed without a real keyring. Mirrors SecretKey
// in apps/capacitor/src/services/secure-store/index.ts.

const SYNC_KEYS = new Set(["sync_token", "sync_auth_verifier", "sync_pending_sign_out"]);

/** A token or a pending sign-out list is a few KB at most; anything bigger is not ours. */
export const MAX_SECRET_LENGTH = 64 * 1024;

export function isSecretKey(key: unknown): key is string {
	return typeof key === "string" && SYNC_KEYS.has(key);
}

export function isSecretValue(value: unknown): value is string {
	return typeof value === "string" && value.length <= MAX_SECRET_LENGTH;
}
