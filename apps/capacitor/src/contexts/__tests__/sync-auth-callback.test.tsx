import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

type Listener = (payload: unknown) => void;
const appListeners = vi.hoisted(() => new Map<string, Listener>());
const authTabListeners = vi.hoisted(() => new Map<string, Listener>());
const toastError = vi.hoisted(() => vi.fn());

vi.mock("@capacitor/app", () => ({
	App: {
		addListener: (event: string, listener: Listener) => {
			appListeners.set(event, listener);
			return Promise.resolve({ remove: () => Promise.resolve() });
		},
		getLaunchUrl: () => Promise.resolve(undefined),
		getInfo: () => Promise.resolve({ id: "app.lesefluss" }),
	},
}));
vi.mock("@capacitor/browser", () => ({ Browser: { close: () => Promise.resolve() } }));
vi.mock("@capacitor/network", () => ({
	Network: { addListener: () => Promise.resolve({ remove: () => Promise.resolve() }) },
}));
vi.mock("../../services/sync/auth-tab", () => ({
	AuthTab: {
		addListener: (event: string, listener: Listener) => {
			authTabListeners.set(event, listener);
			return Promise.resolve({ remove: () => Promise.resolve() });
		},
	},
}));
vi.mock("../../services/sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));
vi.mock("../../components/toast", () => ({
	toast: { error: toastError, success: vi.fn(), warning: vi.fn() },
}));
vi.mock("../../services/backup", () => ({ abandonBackup: vi.fn(async () => {}) }));
vi.mock("../../services/book-series-backfill", () => ({ startSeriesBackfill: vi.fn() }));
vi.mock("../../services/push", () => ({ syncPushRegistration: vi.fn(async () => {}) }));
vi.mock("../../services/series-collections", () => ({ startSeriesReconcile: vi.fn() }));
vi.mock("../../services/social/cache", () => ({
	invalidateAfterSync: vi.fn(),
	useIsOnline: () => true,
}));
vi.mock("../../services/sync/original-upload", () => ({
	resumeOriginalUploads: vi.fn(async () => {}),
}));
vi.mock("../../services/sync/session", () => ({ beginAuthLoginHandoff: vi.fn() }));
vi.mock("../../services/sync", () => ({
	adoptSyncIdentity: vi.fn(() => Promise.resolve()),
	consumeAuthLoginHandoffState: vi.fn(),
	consumeAuthLoginVerifier: vi.fn(async () => "verifier"),
	finalizeVerifiedAuthLoginHandoff: vi.fn(async () => ({ email: "a@b.c" })),
	fullSync: vi.fn(() => Promise.resolve()),
	getCloudStorage: vi.fn(),
	getLastSynced: vi.fn(),
	getToken: vi.fn(async () => null),
	getUserEmail: vi.fn(async () => null),
	IS_WEB_BUILD: false,
	loadServerClockOffset: vi.fn(() => Promise.resolve()),
	NATIVE_SYNC_ENABLED: true,
	notBackedUpMessage: vi.fn(),
	onBooksNotBackedUp: () => () => {},
	onSessionLost: () => () => {},
	signInWithPassword: vi.fn(),
	retryPendingSignOut: vi.fn(async () => {}),
	SYNC_ENABLED: true,
	sessionTokenFromCallback: vi.fn(async () => "session-token"),
	syncedWithBlockedMessage: vi.fn(),
	signOut: vi.fn(),
}));

const { SyncProvider } = await import("../sync-context");
const { consumeAuthLoginHandoffState, consumeAuthLoginVerifier, sessionTokenFromCallback } =
	await import("../../services/sync");

let view: Rendered | null = null;
beforeEach(async () => {
	vi.mocked(consumeAuthLoginHandoffState).mockResolvedValue("nonce");
	view = await render(<SyncProvider>{null}</SyncProvider>);
	await act(async () => {});
});
afterEach(() => {
	view?.unmount();
	view = null;
	toastError.mockClear();
	vi.mocked(sessionTokenFromCallback).mockClear();
	vi.mocked(consumeAuthLoginHandoffState).mockClear();
	vi.mocked(consumeAuthLoginVerifier).mockClear();
});

async function deliver(map: Map<string, Listener>, event: string, payload: unknown) {
	await act(async () => {
		map.get(event)?.(payload);
	});
}

/** The code and state the sign-in was redeemed with, if it was. */
function redeemed(): { code: string | null; state: string | null } | null {
	const params = vi.mocked(sessionTokenFromCallback).mock.calls.at(-1)?.[0];
	return params ? { code: params.get("code"), state: params.get("state") } : null;
}

describe("SyncProvider finishing the app sign-in (LESE-272)", () => {
	it("redeems the code of the App Link callback, read from its fragment", async () => {
		await deliver(appListeners, "appUrlOpen", {
			url: "https://lesefluss.app/auth/app-callback#code=c1&state=nonce",
		});
		expect(redeemed()).toEqual({ code: "c1", state: "nonce" });
	});

	it("redeems the code an Auth Tab returns", async () => {
		await deliver(authTabListeners, "result", {
			status: "ok",
			url: "https://lesefluss.app/auth/app-callback#code=c2&state=nonce",
		});
		expect(redeemed()).toEqual({ code: "c2", state: "nonce" });
	});

	it("refuses a callback whose state is not the one this sign-in issued", async () => {
		await deliver(authTabListeners, "result", {
			status: "ok",
			url: "https://lesefluss.app/auth/app-callback#code=c3&state=other",
		});
		expect(redeemed()).toBeNull();
		expect(toastError).toHaveBeenCalledWith("Sign-in rejected: invalid state");
		expect(consumeAuthLoginVerifier).toHaveBeenCalledOnce();
	});

	it("leaves the verifier to the delivery that already took the state", async () => {
		vi.mocked(consumeAuthLoginHandoffState).mockResolvedValueOnce(null);
		await deliver(appListeners, "appUrlOpen", {
			url: "https://lesefluss.app/auth/app-callback#code=c5&state=nonce",
		});
		expect(consumeAuthLoginHandoffState).toHaveBeenCalledOnce();
		expect(redeemed()).toBeNull();
		expect(consumeAuthLoginVerifier).not.toHaveBeenCalled();
	});

	it("ignores the custom scheme any app can register", async () => {
		await deliver(appListeners, "appUrlOpen", {
			url: "lesefluss://auth-callback?code=c4&state=nonce",
		});
		expect(redeemed()).toBeNull();
		expect(consumeAuthLoginHandoffState).not.toHaveBeenCalled();
	});
});
