import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	available: true,
	backend: "gnome_libsecret",
	userData: "",
	appendSwitch: vi.fn(),
	handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
	senderWindow: vi.fn(),
}));

vi.mock("electron", () => ({
	app: { getPath: () => state.userData, commandLine: { appendSwitch: state.appendSwitch } },
	ipcMain: {
		handle: (channel: string, handler: (event: unknown, payload?: unknown) => unknown) =>
			state.handlers.set(channel, handler),
	},
	safeStorage: {
		isEncryptionAvailable: () => state.available,
		getSelectedStorageBackend: () => state.backend,
		encryptString: (text: string) => Buffer.from(`sealed:${text}`),
		decryptString: (data: Buffer) => data.toString().replace(/^sealed:/, ""),
	},
}));
vi.mock("./ipc", () => ({ senderWindow: state.senderWindow }));
vi.mock("./e2e-hooks", () => ({ e2eKeyring: () => null }));

let keyring: typeof import("./keyring");
const call = (channel: string, payload?: unknown) =>
	state.handlers.get(channel)?.({ sender: "page" }, payload);

beforeEach(async () => {
	vi.resetModules();
	state.available = true;
	state.backend = "gnome_libsecret";
	state.handlers.clear();
	state.senderWindow.mockReset();
	state.userData = mkdtempSync(path.join(os.tmpdir(), "lesefluss-keyring-"));
	keyring = await import("./keyring");
	keyring.registerSecretHandlers();
});
afterEach(() => rmSync(state.userData, { recursive: true, force: true }));

describe("safeStorage cipher", () => {
	it("counts Linux's basic_text backend and a missing keyring as insecure", () => {
		expect(keyring.safeStorageCipher.isSecure()).toBe(true);
		state.available = false;
		expect(keyring.safeStorageCipher.isSecure()).toBe(false);
		state.available = true;
		state.backend = "basic_text";
		expect(keyring.safeStorageCipher.isSecure()).toBe(process.platform !== "linux");
	});
});

describe("Secret Service switch", () => {
	it.runIf(process.platform === "linux")("asks Linux for gnome-libsecret", () => {
		keyring.preferSecretService();
		expect(state.appendSwitch).toHaveBeenCalledWith("password-store", "gnome-libsecret");
	});
});

describe("secret IPC", () => {
	it("checks the caller on every channel before it touches the store", async () => {
		state.senderWindow.mockImplementation(() => {
			throw new Error("ipc: refused a call from outside the app");
		});
		const calls: [string, unknown?][] = [
			["secrets:get", { key: "sync_token" }],
			["secrets:set", { key: "sync_token", value: "x" }],
			["secrets:remove", { key: "sync_token" }],
			["secrets:clear"],
		];
		for (const [channel, payload] of calls) {
			await expect(async () => call(channel, payload)).rejects.toThrow("refused");
		}
		expect(state.senderWindow).toHaveBeenCalledTimes(4);
		expect(existsSync(path.join(state.userData, "secrets.json"))).toBe(false);
	});

	it("round-trips a secret and refuses foreign keys and oversized values", async () => {
		await call("secrets:set", { key: "sync_token", value: "tok" });
		expect(await call("secrets:get", { key: "sync_token" })).toBe("tok");
		await expect(async () => call("secrets:get", { key: "sync_user_email" })).rejects.toThrow(
			"not a secret key",
		);
		await expect(async () => call("secrets:set", { key: "sync_token", value: 5 })).rejects.toThrow(
			"short string",
		);
		await expect(async () =>
			call("secrets:set", { key: "sync_token", value: "x".repeat(64 * 1024 + 1) }),
		).rejects.toThrow("short string");
		await call("secrets:clear");
		expect(await call("secrets:get", { key: "sync_token" })).toBeNull();
	});

	it("refuses with E_NO_KEYRING without a keyring and never logs the secret", async () => {
		state.available = false;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(
			Promise.resolve(call("secrets:set", { key: "sync_token", value: "tok-secret" })),
		).rejects.toThrow("E_NO_KEYRING");
		await expect(
			Promise.resolve(call("secrets:set", { key: "sync_token", value: "tok-secret" })),
		).rejects.toThrow("E_NO_KEYRING");
		expect(warn).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(warn.mock.calls)).not.toContain("tok-secret");
		warn.mockRestore();
	});
});
