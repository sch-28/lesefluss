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
const pendingSignIn = vi.hoisted(() => ({ state: "nonce" as string | null }));
vi.mock("../../services/sync/session", () => ({
	beginAuthLoginHandoff: vi.fn(),
	peekAuthLoginHandoff: vi.fn(async () => ({ state: pendingSignIn.state, verifier: "verifier" })),
	consumeAuthLoginHandoffState: vi.fn(async () => {
		pendingSignIn.state = null;
	}),
	consumeAuthLoginVerifier: vi.fn(async () => "verifier"),
}));
vi.mock("../../services/sync", async () => ({
	...(await vi.importActual<object>("../../services/sync/mobile-handoff")),
	redeemPastedCode: (
		await vi.importActual<typeof import("../../services/sync/pasted-code")>(
			"../../services/sync/pasted-code",
		)
	).redeemPastedCode,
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

const { SyncProvider, useSyncContext } = await import("../sync-context");
const {
	consumeAuthLoginHandoffState,
	consumeAuthLoginVerifier,
	finalizeVerifiedAuthLoginHandoff,
	getToken,
	sessionTokenFromCallback,
} = await import("../../services/sync");

let signInWithCode: (pasted: string) => Promise<void> = async () => {};
function PasteField() {
	signInWithCode = useSyncContext().signInWithCode;
	return null;
}

let view: Rendered | null = null;
beforeEach(async () => {
	pendingSignIn.state = "nonce";
	vi.mocked(consumeAuthLoginHandoffState).mockResolvedValue("nonce");
	view = await render(
		<SyncProvider>
			<PasteField />
		</SyncProvider>,
	);
	await act(async () => {});
});
afterEach(() => {
	view?.unmount();
	view = null;
	toastError.mockClear();
	vi.mocked(sessionTokenFromCallback).mockClear();
	vi.mocked(consumeAuthLoginHandoffState).mockClear();
	vi.mocked(consumeAuthLoginVerifier).mockClear();
	vi.mocked(finalizeVerifiedAuthLoginHandoff).mockClear();
	vi.mocked(getToken).mockResolvedValue(null);
	vi.unstubAllGlobals();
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

describe("a pasted code and the deep link of the same sign-in (LESE-405)", () => {
	const STATE = "nonce";
	let n = 0;
	const freshCode = () => `${String(++n).padStart(3, "0")}${"p".repeat(40)}`;
	const link = (code: string) => ({
		url: `https://lesefluss.app/auth/app-callback#code=${code}&state=${STATE}`,
	});
	const exchangeAnswer = () => ({ ok: true, json: async () => ({ token: "pasted-token" }) });

	it("a deep link arriving after the paste signed in changes nothing and shows no error", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(exchangeAnswer()));
		const code = freshCode();
		await act(async () => {
			await signInWithCode(`${code}.${STATE}`);
		});
		expect(finalizeVerifiedAuthLoginHandoff).toHaveBeenCalledWith("pasted-token");
		vi.mocked(getToken).mockResolvedValue("pasted-token");

		await deliver(appListeners, "appUrlOpen", link(code));
		expect(toastError).not.toHaveBeenCalled();
		expect(sessionTokenFromCallback).not.toHaveBeenCalled();
		expect(finalizeVerifiedAuthLoginHandoff).toHaveBeenCalledOnce();
	});

	it("a deep link while the paste is still redeeming joins it: one exchange, one sign-in", async () => {
		let answer!: (value: unknown) => void;
		const fetchMock = vi.fn().mockReturnValue(
			new Promise((r) => {
				answer = r;
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		const code = freshCode();
		let pasted!: Promise<void>;
		await act(async () => {
			pasted = signInWithCode(`${code}.${STATE}`);
		});
		await deliver(appListeners, "appUrlOpen", link(code));
		await act(async () => {
			answer(exchangeAnswer());
			await pasted;
		});
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(sessionTokenFromCallback).not.toHaveBeenCalled();
		expect(consumeAuthLoginHandoffState).not.toHaveBeenCalled();
		expect(finalizeVerifiedAuthLoginHandoff).toHaveBeenCalledOnce();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("a paste while the deep link is redeeming joins it instead of saying no sign-in is pending", async () => {
		let answer!: (token: string) => void;
		vi.mocked(sessionTokenFromCallback).mockReturnValueOnce(
			new Promise((r) => {
				answer = r;
			}),
		);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const code = freshCode();
		await deliver(appListeners, "appUrlOpen", link(code));
		pendingSignIn.state = null;

		let pasted!: Promise<void>;
		await act(async () => {
			pasted = signInWithCode(`${code}.${STATE}`);
		});
		await act(async () => {
			answer("link-token");
			await pasted;
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(finalizeVerifiedAuthLoginHandoff).toHaveBeenCalledOnce();
		expect(finalizeVerifiedAuthLoginHandoff).toHaveBeenCalledWith("link-token");
		expect(toastError).not.toHaveBeenCalled();
	});

	it("a late link with no sign-in pending says nothing while the app is signed in", async () => {
		vi.mocked(consumeAuthLoginHandoffState).mockResolvedValueOnce(null);
		vi.mocked(getToken).mockResolvedValue("earlier-token");
		await deliver(appListeners, "appUrlOpen", link(freshCode()));
		expect(toastError).not.toHaveBeenCalled();
		expect(sessionTokenFromCallback).not.toHaveBeenCalled();
	});
});
