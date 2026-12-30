import { Preferences } from "@capacitor/preferences";
import {
	type AuthHandoffStorage,
	beginAuthHandoff,
	consumeAuthHandoffState,
	createPkcePair,
	finalizeVerifiedAuthHandoffLogin,
} from "@lesefluss/core";
import { hashKey } from "@tanstack/react-query";
import { syncKeys } from "../db/hooks/query-keys";
import { clearPendingLink } from "../deep-links/pending-link";
import { queryClient } from "../query-client";
import { sittingCarries } from "../reading-sessions/carry";
import { getSecretStore, SecretStorageUnavailableError } from "../secure-store";
import { clearSocialQueries } from "../social/cache";
import { SYNC_URL } from "./auth-client";
import { clearUploadedBlobs } from "./blobs";
import { clearReportedCollectionCovers } from "./collection-cover-refusal";
import { clearContentQuota, clearQuotaBlock } from "./content-quota";
import { clearLocalRevisionsReady } from "./local-revisions";
import { clearMergedLists } from "./merged-lists";
import { clearServerContentIds } from "./server-content-cache";
import { clearServerOlder, getServerOlder } from "./server-older";
import { clearServerPictures } from "./server-pictures";
import { clearSyncHealth, getLastSynced } from "./sync-health";
import { clearWithheldBooks, getWithheldBooks } from "./withheld-books";

/** True when the capacitor app is hosted inside the website (same origin, cookie auth). */
export const IS_WEB_BUILD = import.meta.env.VITE_WEB_BUILD === "true";

/** Sync is available when explicitly configured OR running as web embed. */
export const SYNC_ENABLED = !!SYNC_URL || IS_WEB_BUILD;

/** True when sync runs on native (bearer token) rather than as a web embed (cookie). */
export const NATIVE_SYNC_ENABLED = SYNC_ENABLED && !IS_WEB_BUILD;

// ---------------------------------------------------------------------------
// Token management
// ---------------------------------------------------------------------------

const TOKEN_KEY = "sync_token";

const USER_EMAIL_KEY = "sync_user_email";
const AUTH_STATE_KEY = "sync_auth_state";
const AUTH_VERIFIER_KEY = "sync_auth_verifier";
export const SESSIONS_PUSHED_KEY = "sync_sessions_pushed_at";
const SESSION_TOMBSTONES_KEY = "sync_session_tombstones_at";
const SETTINGS_ADOPTED_KEY = "sync_settings_adopted";

/** The token goes to the secret store; the email and the handoff state are not secrets. */
const authStorage: AuthHandoffStorage = {
	async get(key) {
		if (key === TOKEN_KEY) return getSecretStore().get(TOKEN_KEY);
		const { value } = await Preferences.get({ key });
		return value;
	},
	async set(key, value) {
		if (key === TOKEN_KEY) await getSecretStore().set(TOKEN_KEY, value);
		else await Preferences.set({ key, value });
	},
	async remove(key) {
		if (key === TOKEN_KEY) await getSecretStore().remove(TOKEN_KEY);
		else await Preferences.remove({ key });
	},
};

const authHandoffOptions = {
	stateKey: AUTH_STATE_KEY,
	tokenKey: TOKEN_KEY,
	userEmailKey: USER_EMAIL_KEY,
};

export async function getToken(): Promise<string | null> {
	return getSecretStore().get(TOKEN_KEY);
}

// In memory on purpose: every launch pulls before its first push, as a pull is
// what measures the clock and applies the positions other devices saved meanwhile.
let hasPulledThisSignIn = false;

export function markPullCompleted(): void {
	hasPulledThisSignIn = true;
}

export function hasCompletedPull(): boolean {
	return hasPulledThisSignIn;
}

/** A server rolled back to an older release mid-run: no push until a pull lands again. */
export function forgetCompletedPull(): void {
	hasPulledThisSignIn = false;
}

const sessionLostListeners = new Set<() => void>();

/**
 * Fires when the server rejected the session and the local one was dropped in
 * response, so UI that mirrors "signed in" in React state can follow and tell
 * the user. A sign-out the user asked for does not fire it.
 */
export function onSessionLost(listener: () => void): () => void {
	sessionLostListeners.add(listener);
	return () => sessionLostListeners.delete(listener);
}

export function notifySessionLost(): void {
	for (const listener of sessionLostListeners) listener();
}

export async function clearToken(): Promise<void> {
	await getSecretStore().remove(TOKEN_KEY);
	await getSecretStore().remove(AUTH_VERIFIER_KEY);
	await Preferences.remove({ key: USER_EMAIL_KEY });
	await Preferences.remove({ key: AUTH_STATE_KEY });
	await clearAccountScopedState();
}

/**
 * Drop everything that describes what one specific account's server already holds.
 * Carried into another account it suppresses uploads that account still needs.
 */
export async function clearAccountScopedState(): Promise<void> {
	hasPulledThisSignIn = false;
	await clearServerContentIds();
	await clearMergedLists();
	await clearUploadedBlobs();
	await clearQuotaBlock();
	await clearReportedCollectionCovers();
	await clearServerPictures();
	await clearContentQuota();
	await clearWithheldBooks();
	// Loaded late: the upload module reaches back into this one through authedFetch.
	await (await import("./original-upload")).clearOriginalUploads();
	await (await import("../social/collection-shares")).clearUnconfirmedCopies();
	await (await import("./page-mark-sync")).forgetPageMarkSync();
	await clearServerOlder();
	await resetSessionPushWatermark();
	await Preferences.remove({ key: SESSION_TOMBSTONES_KEY });
	await Preferences.remove({ key: SETTINGS_ADOPTED_KEY });
	await clearSyncHealth();
	clearSocialQueries();
	// Usage and not-backed-up books describe the previous account until a pull lands.
	await queryClient.cancelQueries({ queryKey: syncKeys.all });
	// The library waits for its two notices: emptied, not removed, or it goes back to its spinner.
	const notices = [
		{ queryKey: syncKeys.withheldBooks, empty: await getWithheldBooks() },
		{ queryKey: syncKeys.serverOlder, empty: await getServerOlder() },
	];
	const noticeHashes = new Set(notices.map(({ queryKey }) => hashKey(queryKey)));
	queryClient.removeQueries({
		queryKey: syncKeys.all,
		predicate: (query) => !noticeHashes.has(query.queryHash),
	});
	for (const { queryKey, empty } of notices) queryClient.setQueryData(queryKey, empty);
	await clearPendingLink();
	sittingCarries.clear();
	clearLocalRevisionsReady();
}

/**
 * Bind the local caches to whoever is signed in now, clearing them on a change of
 * account. The web build has no in-app sign-out (the site header calls better-auth
 * directly) and its 401 path never clears a token, so this is the only point where
 * a browser-side account switch is noticed.
 */
export async function adoptSyncIdentity(email: string | null): Promise<void> {
	const { value: previous } = await Preferences.get({ key: USER_EMAIL_KEY });
	if (previous === email) return;
	await clearAccountScopedState();
	if (email) await Preferences.set({ key: USER_EMAIL_KEY, value: email });
	else await Preferences.remove({ key: USER_EMAIL_KEY });
}

/**
 * Reading sessions are pushed incrementally against this watermark. Reset it to
 * force the next push to resend every local session, as another account needs.
 */
export async function resetSessionPushWatermark(): Promise<void> {
	await Preferences.remove({ key: SESSIONS_PUSHED_KEY });
}

/** Server time up to which this device has applied session tombstones; 0 asks for all. */
export async function getSessionTombstoneWatermark(): Promise<number> {
	const { value } = await Preferences.get({ key: SESSION_TOMBSTONES_KEY });
	const parsed = value ? Number(value) : 0;
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/** The next pull then lists every session tombstone the account holds. */
export async function resetSessionTombstoneWatermark(): Promise<void> {
	await Preferences.remove({ key: SESSION_TOMBSTONES_KEY });
}

export async function setSessionTombstoneWatermark(asOf: number): Promise<void> {
	await Preferences.set({ key: SESSION_TOMBSTONES_KEY, value: String(asOf) });
}

export async function getSessionPushWatermark(): Promise<number> {
	const { value } = await Preferences.get({ key: SESSIONS_PUSHED_KEY });
	const parsed = value ? Number(value) : 0;
	// A corrupt value would otherwise reach the query as NaN, which binds NULL and
	// matches no rows, silently stopping session sync for good.
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Whether a sync request can be made now: sync must be enabled, and on native
 * a Bearer token must be present. Logged-out / non-syncing users skip server
 * calls instead of erroring.
 */
export async function isSyncReady(): Promise<boolean> {
	if (!SYNC_ENABLED) return false;
	if (!IS_WEB_BUILD && !(await getToken())) return false;
	return true;
}

/**
 * Whether this device has taken the account's settings at least once. Until it
 * has, the server's settings win regardless of timestamps: a fresh install's
 * defaults are never a choice the user made over what the account holds.
 */
export async function hasAdoptedServerSettings(): Promise<boolean> {
	const { value } = await Preferences.get({ key: SETTINGS_ADOPTED_KEY });
	if (value === "1") return true;
	// Installs that synced before the marker existed already hold the account's
	// settings, plus possibly unpushed edits a forced adopt would throw away.
	if ((await getLastSynced()) === null) return false;
	await markServerSettingsAdopted();
	return true;
}

export async function markServerSettingsAdopted(): Promise<void> {
	await Preferences.set({ key: SETTINGS_ADOPTED_KEY, value: "1" });
}

export async function getUserEmail(): Promise<string | null> {
	const { value } = await Preferences.get({ key: USER_EMAIL_KEY });
	return value;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * Start an auth handoff: generate a random state and a PKCE verifier, persist
 * both, and return the state and the verifier's challenge for the web callback
 * URL. The state defends the deep-link callback against session fixation from
 * other apps ({@link consumeAuthLoginHandoffState}); the verifier lets only this
 * app redeem the code the callback carries ({@link consumeAuthLoginVerifier}).
 */
export async function beginAuthLoginHandoff(): Promise<{ state: string; challenge: string }> {
	const { verifier, challenge } = await createPkcePair();
	// First, so a computer without a keyring stops here, before the browser opens.
	await getSecretStore().set(AUTH_VERIFIER_KEY, verifier);
	const state = await beginAuthHandoff(authStorage, authHandoffOptions);
	return { state, challenge };
}

export async function consumeAuthLoginVerifier(): Promise<string | null> {
	const value = await getSecretStore().get(AUTH_VERIFIER_KEY);
	await getSecretStore().remove(AUTH_VERIFIER_KEY);
	return value;
}

/** The pending sign-in's state and verifier, left in place: a pasted code may still be wrong. */
export async function peekAuthLoginHandoff(): Promise<{
	state: string | null;
	verifier: string | null;
}> {
	const [state, verifier] = await Promise.all([
		authStorage.get(AUTH_STATE_KEY),
		getSecretStore().get(AUTH_VERIFIER_KEY),
	]);
	return { state, verifier };
}

/**
 * Read and clear the pending login state. Call from the deep-link handler and
 * compare against the state echoed back in the callback URL. Concurrent callers
 * get `null` — only the first wins, which prevents two racing `appUrlOpen`
 * events from both passing the state check off the same pending nonce.
 */
export async function consumeAuthLoginHandoffState(): Promise<string | null> {
	return consumeAuthHandoffState(authStorage, authHandoffOptions);
}

/**
 * Store a session token obtained from the deep-link callback and fetch the user
 * email to populate local state. Only call this after verifying the nonce state
 * — the caller is trusted to have confirmed the token is ours, not an attacker's.
 */
export async function finalizeVerifiedAuthLoginHandoff(token: string): Promise<{ email: string }> {
	try {
		return await finalizeVerifiedAuthHandoffLogin(authStorage, {
			...authHandoffOptions,
			token,
			syncUrl: SYNC_URL,
		});
	} catch (err) {
		if (err instanceof SecretStorageUnavailableError) endUnstoredSession(token);
		throw err;
	}
}

/** A session this device could not keep: end it now rather than leave it alive. */
export function endUnstoredSession(token: string): void {
	if (!SYNC_URL) return;
	fetch(`${SYNC_URL}/api/auth/sign-out`, {
		method: "POST",
		// better-auth answers 415 without a JSON content type and keeps the session.
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: "{}",
	}).catch(() => {});
}
