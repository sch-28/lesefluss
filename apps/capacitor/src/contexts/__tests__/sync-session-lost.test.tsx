import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const toastError = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Set<() => void>());
const abandonBackup = vi.hoisted(() => vi.fn(async () => {}));
const scheduleSharedCopyLinks = vi.hoisted(() => vi.fn());
const stopFingerprintQueue = vi.hoisted(() => vi.fn());
const startFingerprintQueue = vi.hoisted(() => vi.fn(() => stopFingerprintQueue));

vi.mock("@capacitor/app", () => ({
	App: {
		addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
		getLaunchUrl: () => Promise.resolve(undefined),
	},
}));
vi.mock("@capacitor/browser", () => ({ Browser: {} }));
vi.mock("@capacitor/network", () => ({
	Network: { addListener: () => Promise.resolve({ remove: () => Promise.resolve() }) },
}));
vi.mock("../../components/toast", () => ({
	toast: { error: toastError, success: vi.fn(), warning: vi.fn() },
}));
vi.mock("../../services/backup", () => ({ abandonBackup }));
vi.mock("../../services/book-series-backfill", () => ({ startSeriesBackfill: vi.fn() }));
vi.mock("../../services/push", () => ({ syncPushRegistration: vi.fn() }));
vi.mock("../../services/series-collections", () => ({ startSeriesReconcile: vi.fn() }));
vi.mock("../../services/social/cache", () => ({
	invalidateAfterSync: vi.fn(),
	useIsOnline: () => true,
}));
vi.mock("../../services/social/collection-shares", () => ({ scheduleSharedCopyLinks }));
vi.mock("../../services/connectors/storage-fingerprint-queue", () => ({ startFingerprintQueue }));
vi.mock("../../services/sync/original-upload", () => ({
	resumeOriginalUploads: vi.fn(async () => {}),
}));
vi.mock("../../services/sync", () => ({
	adoptSyncIdentity: vi.fn(() => Promise.resolve()),
	consumeAuthLoginHandoffState: vi.fn(),
	consumeAuthLoginVerifier: vi.fn(),
	finalizeVerifiedAuthLoginHandoff: vi.fn(),
	fullSync: vi.fn(() => Promise.resolve()),
	getCloudStorage: vi.fn(),
	getToken: vi.fn(),
	getUserEmail: vi.fn(),
	IS_WEB_BUILD: true,
	loadServerClockOffset: vi.fn(() => Promise.resolve()),
	NATIVE_SYNC_ENABLED: false,
	notBackedUpMessage: vi.fn(),
	onBooksNotBackedUp: () => () => {},
	onSessionLost: (listener: () => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	signInWithPassword: vi.fn(),
	retryPendingSignOut: vi.fn(),
	SYNC_ENABLED: true,
	sessionTokenFromCallback: vi.fn(),
	syncedWithBlockedMessage: vi.fn(),
	signOut: vi.fn(),
}));

const { SyncProvider, useSyncContext } = await import("../sync-context");
const { adoptSyncIdentity, signOut } = await import("../../services/sync");

function serveSession(user: { email: string } | null) {
	vi.stubGlobal(
		"fetch",
		vi.fn(() => Promise.resolve(new Response(JSON.stringify(user ? { user } : null)))),
	);
}

async function loseSession() {
	await act(async () => {
		for (const listener of listeners) listener();
	});
}

let view: Rendered | null = null;
afterEach(() => {
	view?.unmount();
	view = null;
	toastError.mockClear();
	scheduleSharedCopyLinks.mockClear();
	startFingerprintQueue.mockClear();
	stopFingerprintQueue.mockClear();
	vi.mocked(adoptSyncIdentity).mockClear();
	vi.unstubAllGlobals();
});

describe("SyncProvider when a request answers 401", () => {
	it("says nothing to a web user who was never signed in", async () => {
		serveSession(null);
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await loseSession();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("tells a signed-in user the session expired", async () => {
		serveSession({ email: "a@b.c" });
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await act(async () => {});
		await loseSession();
		expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/session expired/));
		toastError.mockClear();
		await loseSession();
		expect(toastError).not.toHaveBeenCalled();
	});
});

describe("SyncProvider restoring a web session", () => {
	it("drops the previous account's state once the site says nobody is signed in", async () => {
		serveSession(null);
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await act(async () => {});
		expect(adoptSyncIdentity).toHaveBeenCalledWith(null);
	});

	it("keeps it when the session check itself fails", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.resolve(new Response("", { status: 503 }))),
		);
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await act(async () => {});
		expect(adoptSyncIdentity).not.toHaveBeenCalled();
	});
});

describe("SyncProvider signing out", () => {
	it("cancels a running backup first, so sign-out does not wait behind its sync lock", async () => {
		serveSession({ email: "a@b.c" });
		let logout: (() => Promise<void>) | undefined;
		function Grab() {
			logout = useSyncContext().logout;
			return null;
		}
		view = await render(
			<SyncProvider>
				<Grab />
			</SyncProvider>,
		);
		await act(async () => {
			await logout?.();
		});
		expect(abandonBackup).toHaveBeenCalledOnce();
		expect(abandonBackup.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(signOut).mock.invocationCallOrder[0] ?? 0,
		);
	});
});

describe("SyncProvider and lists shared with this library (LESE-418)", () => {
	it("starts fingerprinting and links shared places once signed in, and stops on leaving", async () => {
		serveSession({ email: "a@b.c" });
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await act(async () => {});
		expect(startFingerprintQueue).toHaveBeenCalledOnce();
		expect(scheduleSharedCopyLinks).toHaveBeenCalled();
		view.unmount();
		view = null;
		expect(stopFingerprintQueue).toHaveBeenCalledOnce();
	});

	it("does neither for a web user who is not signed in", async () => {
		serveSession(null);
		view = await render(<SyncProvider>{null}</SyncProvider>);
		await act(async () => {});
		expect(startFingerprintQueue).not.toHaveBeenCalled();
		expect(scheduleSharedCopyLinks).not.toHaveBeenCalled();
	});
});

describe("SyncProvider and a sync that fails in the background (LESE-422)", () => {
	it("hands its error to Settings under Last synced, and drops it after the next good sync", async () => {
		const { recordSyncFailure, recordSyncSuccess } = await import(
			"../../services/sync/sync-health"
		);
		serveSession({ email: "a@b.c" });
		let shown: { syncError: string | null; lastSynced: number | null } | undefined;
		function Grab() {
			const { syncError, lastSynced } = useSyncContext();
			shown = { syncError, lastSynced };
			return null;
		}
		view = await render(
			<SyncProvider>
				<Grab />
			</SyncProvider>,
		);
		await act(async () => {});
		await act(async () => recordSyncFailure(new TypeError("Failed to fetch")));
		expect(shown?.syncError).toBe("Couldn't reach Lesefluss. Try again later.");
		await act(() => recordSyncSuccess(1_000));
		expect(shown).toEqual({ syncError: null, lastSynced: 1_000 });
	});
});
