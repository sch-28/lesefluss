import { Browser } from "@capacitor/browser";
import type { PluginListenerHandle } from "@capacitor/core";
import { Network } from "@capacitor/network";
import type React from "react";
import {
	type Dispatch,
	type ReactNode,
	type SetStateAction,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { toast } from "../components/toast";
import { authCallbackParams } from "../services/app-variant";
import { abandonBackup } from "../services/backup";
import { startSeriesBackfill } from "../services/book-series-backfill";
import { checkWatchedFoldersOnOpen, watchSummaryToast } from "../services/connectors/folder-watch";
import { startFingerprintQueue } from "../services/connectors/storage-fingerprint-queue";
import { getLaunchUrls, onAppUrlOpen, onResume } from "../services/platform/app-events";
import { syncPushRegistration } from "../services/push";
import { startSeriesReconcile } from "../services/series-collections";
import { invalidateAfterSync, useIsOnline } from "../services/social/cache";
import { scheduleSharedCopyLinks } from "../services/social/collection-shares";
import {
	adoptSyncIdentity,
	consumeAuthLoginHandoffState,
	consumeAuthLoginVerifier,
	finalizeVerifiedAuthLoginHandoff,
	fullSync,
	getCloudStorage,
	getToken,
	getUserEmail,
	IS_WEB_BUILD,
	loadServerClockOffset,
	NATIVE_SYNC_ENABLED,
	notBackedUpMessage,
	onBooksNotBackedUp,
	onSessionLost,
	redeemPastedCode,
	signInWithPassword as requestPasswordSignIn,
	retryPendingSignOut,
	runHandoffSignIn,
	SYNC_ENABLED,
	sessionTokenFromCallback,
	syncedWithBlockedMessage,
	signOut as syncSignOut,
} from "../services/sync";
import { AuthTab, type AuthTabResult } from "../services/sync/auth-tab";
import { onAuthTabResult } from "../services/sync/browser-sign-in";
import {
	keptCollectionCoverMessage,
	onCollectionCoversKept,
} from "../services/sync/collection-cover-refusal";
import { resumeOriginalUploads } from "../services/sync/original-upload";
import { SIGN_IN_FAILED_MESSAGE } from "../services/sync/sign-in-copy";
import { syncErrorText, useSyncHealth } from "../services/sync/sync-health";
import { watchWebForeground } from "../services/sync/web-foreground-sync";
import { log } from "../utils/log";
import { SyncContext, type SyncContextType } from "./sync-context-value";

export { useSyncContext } from "./sync-context-value";

function hasEmail(v: unknown): v is { email: string } {
	return (
		typeof v === "object" && v !== null && typeof (v as { email?: unknown }).email === "string"
	);
}

// Imported on demand: the router's route tree imports this provider's consumers.
function openCloudSyncSettings(): void {
	void import("../router").then(({ router }) => router.navigate({ to: "/tabs/settings/sync" }));
}

const CLOUD_STORAGE_TOAST = {
	action: { label: "View storage", onClick: openCloudSyncSettings },
	// Names books the user may need to act on; the default dismisses too soon to read.
	duration: 10_000,
};

/**
 * Shared register/cleanup skeleton for plugin and app-event listener hooks.
 * `register` adds the listener and resolves to its handle; the skeleton handles
 * ref-based handler freshness, race-free cleanup, and rejection logging.
 */
function useListenerHandle<H>(
	register: (invokeLatest: H) => Promise<PluginListenerHandle>,
	handler: H,
	enabled: boolean,
	label: string,
) {
	const handlerRef = useRef(handler);
	useLayoutEffect(() => {
		handlerRef.current = handler;
	});

	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		let handle: PluginListenerHandle | null = null;

		// Forward to the latest handler via the ref so callers can pass inline
		// lambdas without re-registering on every render.
		const proxy = ((...args: unknown[]) =>
			(handlerRef.current as (...a: unknown[]) => unknown)(...args)) as H;

		register(proxy)
			.then((h) => {
				if (cancelled) void h.remove();
				else handle = h;
			})
			.catch((err) => log.warn("sync", `${label} listener failed:`, err));

		return () => {
			cancelled = true;
			void handle?.remove();
		};
	}, [enabled, register, label]);
}

function useNetworkOnlineListener(handler: () => void, enabled: boolean) {
	const register = useCallback(
		(invoke: () => void) =>
			Network.addListener("networkStatusChange", (status) => {
				if (status.connected) invoke();
			}),
		[],
	);
	useListenerHandle(register, handler, enabled, "networkStatusChange");
}

const asHandle = (unsubscribe: () => void): Promise<PluginListenerHandle> =>
	Promise.resolve({ remove: async () => unsubscribe() });

function useAppUrlOpenListener(handler: (url: string) => void | Promise<void>, enabled: boolean) {
	const register = useCallback(
		(invoke: (url: string) => void | Promise<void>) => asHandle(onAppUrlOpen(invoke)),
		[],
	);
	useListenerHandle(register, handler, enabled, "appUrlOpen");
}

function useAuthTabResultListener(
	handler: (result: AuthTabResult) => void | Promise<void>,
	enabled: boolean,
) {
	const register = useCallback(
		(invoke: (result: AuthTabResult) => void | Promise<void>) =>
			AuthTab ? AuthTab.addListener("result", invoke) : Promise.resolve({ remove: async () => {} }),
		[],
	);
	useListenerHandle(register, handler, enabled && AuthTab !== null, "authTabResult");
}

function useAppResumeListener(handler: () => void | Promise<void>, enabled: boolean) {
	const register = useCallback(
		(invoke: () => void | Promise<void>) => asHandle(onResume(invoke)),
		[],
	);
	useListenerHandle(register, handler, enabled, "resume");
}

// --- Sync sub-hooks ---------------------------------------------------------

function useRestoreSession(
	setIsLoggedIn: Dispatch<SetStateAction<boolean>>,
	setUserEmail: Dispatch<SetStateAction<string | null>>,
	setIsSyncing: Dispatch<SetStateAction<boolean>>,
	setLastSynced: Dispatch<SetStateAction<number | null>>,
	setSyncError: Dispatch<SetStateAction<string | null>>,
	setIsSessionResolved: Dispatch<SetStateAction<boolean>>,
) {
	useEffect(() => {
		if (!SYNC_ENABLED) return;
		let cancelled = false;

		(async () => {
			setSyncError(null);
			setIsSyncing(true);
			try {
				if (IS_WEB_BUILD) {
					const res = await fetch("/api/auth/get-session", { credentials: "include" });
					if (!res.ok || cancelled) return;
					const data: unknown = await res.json();
					const user =
						typeof data === "object" && data !== null
							? (data as { user?: unknown }).user
							: undefined;
					if (cancelled) return;
					if (!hasEmail(user)) {
						// A sign-out from the site header clears nothing in the app, so the
						// previous account's state (its withheld-book hint) goes here.
						await adoptSyncIdentity(null);
						return;
					}
					// Before any sync runs: drops caches describing the previous
					// account's server state if a different user signed in.
					await adoptSyncIdentity(user.email);
					setIsLoggedIn(true);
					setUserEmail(user.email);
					setIsSessionResolved(true);
				} else {
					const token = await getToken();
					if (!token || cancelled) return;
					setIsLoggedIn(true);
					setIsSessionResolved(true);
					setUserEmail(await getUserEmail());
				}
				await fullSync();
				invalidateAfterSync();
				if (!cancelled) setLastSynced(Date.now());
			} catch (err) {
				if (cancelled) return;
				setSyncError(syncErrorText(err));
				log.warn("sync", "initial sync failed:", err);
			} finally {
				if (!cancelled) {
					setIsSessionResolved(true);
					setIsSyncing(false);
				}
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [
		setIsLoggedIn,
		setIsSyncing,
		setLastSynced,
		setSyncError,
		setUserEmail,
		setIsSessionResolved,
	]);
}

function useResumeSync(setLastSynced: Dispatch<SetStateAction<number | null>>) {
	useAppResumeListener(async () => {
		const token = await getToken();
		if (!token) return;
		try {
			await fullSync();
			invalidateAfterSync();
			setLastSynced(Date.now());
			// A friend's list may have been keyed while the app was away: link its places up.
			scheduleSharedCopyLinks();
		} catch (err) {
			log.warn("sync", "resume sync failed:", err);
		}
	}, NATIVE_SYNC_ENABLED);
}

function useWebResumeSync(
	isLoggedIn: boolean,
	setLastSynced: Dispatch<SetStateAction<number | null>>,
) {
	useEffect(() => {
		if (!IS_WEB_BUILD || !isLoggedIn) return;
		return watchWebForeground(async () => {
			try {
				await fullSync();
				invalidateAfterSync();
				setLastSynced(Date.now());
				scheduleSharedCopyLinks();
			} catch (err) {
				log.warn("sync", "web resume sync failed:", err);
			}
		});
	}, [isLoggedIn, setLastSynced]);
}

function useMobileAuthCallback(
	completeLogin: (token: string) => Promise<void>,
	setSyncError: Dispatch<SetStateAction<string | null>>,
) {
	// Dedupe: cold-start `getLaunchUrl()` and the `appUrlOpen` listener can both
	// surface the same URL on some devices; only process each URL once.
	const lastHandledUrl = useRef<string | null>(null);

	const signInFromCallback = useCallback(
		async (params: URLSearchParams) => {
			const expectedState = await consumeAuthLoginHandoffState();
			// No sign-in pending while signed in: a late link of a sign-in that already finished.
			if (!expectedState && (await getToken())) return;
			if (!expectedState || expectedState !== params.get("state")) {
				// A forged state spends the pending sign-in, so its verifier goes too. With no
				// state left, a concurrent delivery is still redeeming and needs the verifier.
				if (expectedState) await consumeAuthLoginVerifier().catch(() => null);
				throw new Error("Sign-in rejected: invalid state");
			}
			setSyncError(null);
			await Browser.close().catch(() => {});
			const verifier = await consumeAuthLoginVerifier();
			await completeLogin(await sessionTokenFromCallback(params, verifier));
		},
		[completeLogin, setSyncError],
	);

	const handleUrl = useCallback(
		async (url: string) => {
			if (lastHandledUrl.current === url) return;
			lastHandledUrl.current = url;

			const params = authCallbackParams(url);
			if (!params) return;

			try {
				// Joins a pasted code or an earlier delivery already redeeming this sign-in (LESE-405).
				await runHandoffSignIn(params.get("code") ?? "", () => signInFromCallback(params));
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Sign-in failed";
				setSyncError(msg);
				toast.error(msg);
				log.error("auth", "mobile login failed:", err);
			}
		},
		[signInFromCallback, setSyncError],
	);

	useAppUrlOpenListener((url) => void handleUrl(url), NATIVE_SYNC_ENABLED);
	useAuthTabResultListener(
		(result) =>
			onAuthTabResult(result, (url) => void handleUrl(url)).catch((err) => {
				setSyncError(SIGN_IN_FAILED_MESSAGE);
				toast.error(SIGN_IN_FAILED_MESSAGE);
				log.error("auth", "sign-in restart failed:", err);
			}),
		NATIVE_SYNC_ENABLED,
	);

	// Cold-start case: Android killed the app during the OAuth round-trip and
	// re-launched it via the deep-link intent. Capacitor doesn't replay the
	// `appUrlOpen` event for the launching intent, so we have to fetch the
	// URL ourselves on mount.
	useEffect(() => {
		if (!NATIVE_SYNC_ENABLED) return;
		getLaunchUrls()
			.then((urls) => {
				for (const url of urls) void handleUrl(url);
			})
			.catch((err) => log.warn("auth", "getLaunchUrls failed:", err));
	}, [handleUrl]);
}

// --- Provider ---------------------------------------------------------------

export const SyncProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
	const [isLoggedIn, setIsLoggedIn] = useState(false);
	const [userEmail, setUserEmail] = useState<string | null>(null);
	const [isSyncing, setIsSyncing] = useState(false);
	// Bumped by every full sync, for the effects that run after one; what the user sees is `health`.
	const [lastSynced, setLastSynced] = useState<number | null>(null);
	const health = useSyncHealth();
	const [syncError, setSyncError] = useState<string | null>(null);
	// A sync that reached the server since replaces whatever failed before it.
	useEffect(() => {
		if (health.lastSyncedAt !== null) setSyncError(null);
	}, [health.lastSyncedAt]);

	const [isSessionResolved, setIsSessionResolved] = useState(!SYNC_ENABLED);
	useRestoreSession(
		setIsLoggedIn,
		setUserEmail,
		setIsSyncing,
		setLastSynced,
		setSyncError,
		setIsSessionResolved,
	);
	useEffect(() => {
		if (!isSessionResolved || isSyncing) return;
		startSeriesReconcile();
		startSeriesBackfill();
		// After the first sync, so a file another device just added is known by then.
		checkWatchedFoldersOnOpen((summary) => {
			const said = watchSummaryToast(summary);
			if (said) toast[said.kind](said.message);
		});
	}, [isSessionResolved, isSyncing]);
	useResumeSync(setLastSynced);
	useWebResumeSync(isLoggedIn, setLastSynced);

	const handleRetrySignOut = useCallback(() => {
		retryPendingSignOut().catch((err) => log.warn("sync", "pending sign-out retry failed:", err));
	}, []);
	useEffect(() => {
		if (NATIVE_SYNC_ENABLED) handleRetrySignOut();
	}, [handleRetrySignOut]);
	useEffect(() => {
		loadServerClockOffset().catch((err) =>
			log.warn("sync", "could not restore the server clock offset:", err),
		);
	}, []);
	useAppResumeListener(handleRetrySignOut, NATIVE_SYNC_ENABLED);
	useNetworkOnlineListener(handleRetrySignOut, NATIVE_SYNC_ENABLED);

	const isOnline = useIsOnline();
	useEffect(() => {
		if (!SYNC_ENABLED || !isLoggedIn || !isOnline) return;
		resumeOriginalUploads().catch((err) => log.warn("sync", "could not resume file uploads:", err));
		// lastSynced: a book that had not reached the server may have now.
	}, [isLoggedIn, isOnline, lastSynced]);

	useEffect(() => {
		if (!SYNC_ENABLED || !isLoggedIn) return;
		scheduleSharedCopyLinks();
		return startFingerprintQueue();
	}, [isLoggedIn]);

	const isPushSyncEnabled = isLoggedIn && !IS_WEB_BUILD;
	const handleSyncPush = useCallback(() => {
		syncPushRegistration().catch((err) => log.warn("push", "registration failed:", err));
	}, []);
	useEffect(() => {
		if (isPushSyncEnabled) handleSyncPush();
	}, [isPushSyncEnabled, handleSyncPush]);
	useAppResumeListener(handleSyncPush, isPushSyncEnabled);

	// Shared tail of every native sign-in: the deep-link callback and the in-app
	// password form both end up with a raw session token and finish identically.
	// A failed token check rejects so the caller surfaces it where the user is;
	// a failed first sync is reported here, since by then the user is signed in
	// and the caller's UI is gone.
	const completeLogin = useCallback(async (token: string) => {
		setIsSyncing(true);
		try {
			const { email } = await finalizeVerifiedAuthLoginHandoff(token);
			setIsLoggedIn(true);
			setUserEmail(email || null);
			toast.success(email ? `Signed in as ${email}` : "Signed in");
			try {
				await fullSync();
				invalidateAfterSync();
				setLastSynced(Date.now());
			} catch (err) {
				const msg = syncErrorText(err);
				setSyncError(msg);
				toast.error(msg);
				log.warn("sync", "first sync after sign-in failed:", err);
			}
		} finally {
			setIsSyncing(false);
		}
	}, []);
	useMobileAuthCallback(completeLogin, setSyncError);

	const signInWithPassword = useCallback(
		async (email: string, password: string) => {
			setSyncError(null);
			const token = await requestPasswordSignIn(email, password);
			await completeLogin(token);
		},
		[completeLogin],
	);

	const signInWithCode = useCallback(
		async (pasted: string) => {
			setSyncError(null);
			await redeemPastedCode(pasted, completeLogin);
		},
		[completeLogin],
	);

	const signInWithSessionToken = useCallback(
		async (token: string) => {
			setSyncError(null);
			await completeLogin(token);
		},
		[completeLogin],
	);
	// A 401 anywhere drops the session; the signed-in flag must not outlive it,
	// or screens behind it keep showing an error where the sign-in prompt belongs.
	// A signed-out web user's background calls also answer 401; only a session
	// the user had can expire.
	const isLoggedInRef = useRef(isLoggedIn);
	isLoggedInRef.current = isLoggedIn;
	useEffect(
		() =>
			onSessionLost(() => {
				const wasLoggedIn = isLoggedInRef.current;
				setIsLoggedIn(false);
				setUserEmail(null);
				if (wasLoggedIn) toast.error("Your session expired. Sign in again to keep syncing.");
			}),
		[],
	);

	const logout = useCallback(async () => {
		await abandonBackup();
		await syncSignOut();
		setIsLoggedIn(false);
		setUserEmail(null);
		setLastSynced(null);
		setSyncError(null);
	}, []);

	useEffect(
		() =>
			onBooksNotBackedUp((books) => toast.warning(notBackedUpMessage(books), CLOUD_STORAGE_TOAST)),
		[],
	);
	useEffect(
		() =>
			onCollectionCoversKept((kept) =>
				toast.warning(keptCollectionCoverMessage(kept), CLOUD_STORAGE_TOAST),
			),
		[],
	);

	const syncNow = useCallback(async () => {
		setSyncError(null);
		setIsSyncing(true);
		try {
			await fullSync({ reportNotBackedUp: false });
			invalidateAfterSync();
			setLastSynced(Date.now());
			// Asked for by the user, so every blocked book counts, not only new ones.
			const { notBackedUp } = await getCloudStorage();
			if (notBackedUp.length > 0) {
				toast.warning(syncedWithBlockedMessage(notBackedUp.length), CLOUD_STORAGE_TOAST);
			} else {
				toast.success("Synced");
			}
		} catch (err) {
			const msg = syncErrorText(err);
			setSyncError(msg);
			toast.error(msg);
		} finally {
			setIsSyncing(false);
		}
	}, []);

	const value: SyncContextType = {
		isLoggedIn,
		isSessionResolved,
		userEmail,
		isSyncing,
		lastSynced: health.lastSyncedAt,
		syncError: syncError ?? health.lastError,
		logout,
		syncNow,
		signInWithPassword,
		signInWithSessionToken,
		signInWithCode,
	};

	return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
};
