import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const preferenceStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

vi.mock("../auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

import { createHash, webcrypto } from "node:crypto";
import {
	beginAuthLoginHandoff,
	consumeAuthLoginHandoffState,
	consumeAuthLoginVerifier,
	finalizeVerifiedAuthLoginHandoff,
	sessionTokenFromCallback,
} from "../index";

describe("Capacitor auth handoff", () => {
	beforeEach(() => {
		preferenceStore.clear();
		vi.stubGlobal("crypto", {
			randomUUID: () => "state-1",
			getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
			subtle: webcrypto.subtle,
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("stores and consumes the same state key used by the existing mobile flow", async () => {
		await expect(beginAuthLoginHandoff()).resolves.toMatchObject({ state: "state-1" });
		expect(preferenceStore.get("sync_auth_state")).toBe("state-1");
		await expect(consumeAuthLoginHandoffState()).resolves.toBe("state-1");
		await expect(consumeAuthLoginHandoffState()).resolves.toBeNull();
	});

	it("stores verified token and email in the existing Preferences keys", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ user: { email: "reader@example.com" } }),
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(finalizeVerifiedAuthLoginHandoff("session-token")).resolves.toEqual({
			email: "reader@example.com",
		});

		expect(preferenceStore.get("sync_token")).toBe("session-token");
		expect(preferenceStore.get("sync_user_email")).toBe("reader@example.com");
		expect(fetchMock).toHaveBeenCalledWith("https://lesefluss.app/api/auth/get-session", {
			headers: { Authorization: "Bearer session-token" },
		});
	});

	it("keeps a verifier whose S256 challenge goes to the server, once (LESE-249)", async () => {
		const { challenge } = await beginAuthLoginHandoff();
		const verifier = await consumeAuthLoginVerifier();
		expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(challenge).toBe(
			createHash("sha256")
				.update(verifier ?? "")
				.digest("base64url"),
		);
		await expect(consumeAuthLoginVerifier()).resolves.toBeNull();
	});

	it("redeems a callback code with the verifier", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) });
		vi.stubGlobal("fetch", fetchMock);
		const params = new URLSearchParams({ code: "c", state: "s" });

		await expect(sessionTokenFromCallback(params, "v")).resolves.toBe("fresh");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://lesefluss.app/api/auth/mobile-handoff/exchange",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: "c", verifier: "v" }),
			},
		);
	});

	it("fails a code the server refuses, or one without a verifier", async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) });
		vi.stubGlobal("fetch", fetchMock);
		const params = new URLSearchParams({ code: "c" });
		await expect(sessionTokenFromCallback(params, null)).rejects.toThrow("Sign-in failed");
		expect(fetchMock).not.toHaveBeenCalled();
		await expect(sessionTokenFromCallback(params, "v")).rejects.toThrow("Sign-in failed");
	});

	it("says the server is unreachable when the exchange cannot connect", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		await expect(sessionTokenFromCallback(new URLSearchParams({ code: "c" }), "v")).rejects.toThrow(
			"Can't reach the server",
		);
	});

	it("refuses a callback that carries a session token instead of a code", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			sessionTokenFromCallback(new URLSearchParams({ token: "t" }), "v"),
		).rejects.toThrow("Sign-in failed");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
