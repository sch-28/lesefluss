import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { preferences, secrets, keyring } = vi.hoisted(() => ({
	preferences: new Map<string, string>(),
	secrets: new Map<string, string>(),
	keyring: { available: true },
}));

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferences.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferences.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferences.delete(key);
		}),
	},
}));
vi.mock("../../desktop", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../desktop")>()),
	getDesktopBridge: () => ({
		secrets: {
			get: async (key: string) => secrets.get(key) ?? null,
			set: async (key: string, value: string) => {
				if (!keyring.available) {
					throw new Error(`Error invoking remote method 'secrets:set': Error: E_NO_KEYRING`);
				}
				secrets.set(key, value);
			},
			remove: async (key: string) => void secrets.delete(key),
			clear: async () => secrets.clear(),
		},
	}),
}));
// Sign-out's last push needs a database; these tests are about the credentials only.
vi.mock("../session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../session")>()),
	isSyncReady: vi.fn(async () => false),
}));
vi.mock("../auth-client", () => ({ SYNC_URL: "https://lesefluss.test", syncAuthClient: null }));
const connectorStore = vi.hoisted(() => ({ clear: vi.fn(), remove: vi.fn() }));
vi.mock("../../connectors/secure-store", () => ({
	secureClear: connectorStore.clear,
	secureRemove: connectorStore.remove,
	secureGet: vi.fn(async () => null),
	secureSet: vi.fn(async () => {}),
}));
vi.mock("../../push", () => ({
	unregisterPush: vi.fn(async () => {}),
	clearDeliveredPushes: vi.fn(async () => {}),
}));

import { trackImport } from "../../connectors/running-imports";
import { SecretStorageUnavailableError } from "../../secure-store";
import {
	beginAuthLoginHandoff,
	consumeAuthLoginVerifier,
	finalizeVerifiedAuthLoginHandoff,
	getToken,
	retryPendingSignOut,
	signOut,
} from "../index";
import { clearToken } from "../session";

function answer(routes: Record<string, () => Response>) {
	const fetchMock = vi.fn(async (url: string) => {
		const path = new URL(url).pathname;
		return routes[path]?.() ?? new Response(null, { status: 503 });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("sign-in on the desktop", () => {
	beforeEach(() => {
		preferences.clear();
		secrets.clear();
		keyring.available = true;
		vi.stubGlobal("crypto", {
			randomUUID: () => "state-1",
			getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
			subtle: webcrypto.subtle,
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("keeps the token and the verifier in the secret store, never in Preferences", async () => {
		await beginAuthLoginHandoff();
		expect(secrets.has("sync_auth_verifier")).toBe(true);
		expect(preferences.get("sync_auth_state")).toBe("state-1");
		expect(await consumeAuthLoginVerifier()).toBeTruthy();
		expect(secrets.has("sync_auth_verifier")).toBe(false);

		answer({
			"/api/auth/get-session": () => Response.json({ user: { email: "reader@example.com" } }),
		});
		await finalizeVerifiedAuthLoginHandoff("tok-1");
		expect(secrets.get("sync_token")).toBe("tok-1");
		expect(await getToken()).toBe("tok-1");
		expect([...preferences.values()]).not.toContain("tok-1");
		expect(preferences.get("sync_user_email")).toBe("reader@example.com");

		await clearToken();
		expect(secrets.size).toBe(0);
		expect(preferences.has("sync_user_email")).toBe(false);
	});

	it("without a keyring stops before the browser opens and stores nothing", async () => {
		keyring.available = false;
		await expect(beginAuthLoginHandoff()).rejects.toBeInstanceOf(SecretStorageUnavailableError);
		expect(preferences.has("sync_auth_state")).toBe(false);
		expect(secrets.size).toBe(0);
	});

	it("without a keyring ends the session the server just issued and keeps no token", async () => {
		keyring.available = false;
		const fetchMock = answer({ "/api/auth/sign-out": () => new Response(null, { status: 200 }) });
		await expect(finalizeVerifiedAuthLoginHandoff("tok-orphan")).rejects.toBeInstanceOf(
			SecretStorageUnavailableError,
		);
		expect(secrets.size).toBe(0);
		expect([...preferences.values()]).not.toContain("tok-orphan");
		await vi.waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				"https://lesefluss.test/api/auth/sign-out",
				expect.objectContaining({
					method: "POST",
					headers: expect.objectContaining({ Authorization: "Bearer tok-orphan" }),
				}),
			),
		);
		expect(fetchMock.mock.calls.some(([url]) => String(url).includes("get-session"))).toBe(false);
	});

	it("keeps sign-outs still to send in the secret store", async () => {
		secrets.set("sync_pending_sign_out", JSON.stringify(["a", "b"]));
		answer({ "/api/auth/sign-out": () => new Response(null, { status: 200 }) });
		await retryPendingSignOut();
		expect(secrets.has("sync_pending_sign_out")).toBe(false);
		expect(preferences.has("sync_pending_sign_out")).toBe(false);
	});

	it("keeps a sign-out the server could not take yet encrypted, not in Preferences", async () => {
		secrets.set("sync_pending_sign_out", JSON.stringify(["a"]));
		answer({});
		await retryPendingSignOut();
		expect(secrets.get("sync_pending_sign_out")).toBe(JSON.stringify(["a"]));
		expect(preferences.has("sync_pending_sign_out")).toBe(false);
	});

	it("keeps own-storage passwords through a sign-out, in both stores that hold them", async () => {
		secrets.set("sync_token", "tok-live");
		secrets.set("connector-secret:nas", "pw");
		answer({ "/api/auth/sign-out": () => new Response(null, { status: 200 }) });
		await signOut();
		expect(secrets.has("sync_token")).toBe(false);
		expect(secrets.get("connector-secret:nas")).toBe("pw");
		expect(connectorStore.clear).not.toHaveBeenCalled();
		expect(connectorStore.remove).not.toHaveBeenCalled();
	});

	it("stops a running folder import before the token goes, so no book lands signed out (LESE-406)", async () => {
		secrets.set("sync_token", "tok-live");
		answer({ "/api/auth/sign-out": () => new Response(null, { status: 200 }) });
		let tokenWhenStopped: string | undefined;
		const run = trackImport(
			"nas",
			undefined,
			(signal) =>
				new Promise<void>((resolve) => {
					signal.addEventListener("abort", () =>
						setTimeout(() => {
							tokenWhenStopped = secrets.get("sync_token");
							resolve();
						}),
					);
				}),
		);
		await signOut();
		await run;
		expect(tokenWhenStopped).toBe("tok-live");
		expect(secrets.has("sync_token")).toBe(false);
	});

	it("ends the session at once when the keyring can no longer keep its sign-out", async () => {
		secrets.set("sync_token", "tok-live");
		keyring.available = false;
		const fetchMock = answer({ "/api/auth/sign-out": () => new Response(null, { status: 200 }) });
		await signOut();
		expect(secrets.size).toBe(0);
		expect([...preferences.values()]).not.toContain("tok-live");
		await vi.waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				"https://lesefluss.test/api/auth/sign-out",
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: "Bearer tok-live" }),
				}),
			),
		);
	});
});
