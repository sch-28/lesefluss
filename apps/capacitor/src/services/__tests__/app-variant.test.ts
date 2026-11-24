import type { ReaderFlags } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
}));
vi.mock("../sync/auth-client", () => ({ SYNC_URL: "https://sync.test", syncAuthClient: null }));
const browserOpen = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/browser", () => ({ Browser: { open: browserOpen } }));
vi.mock("../sync/session", () => ({
	beginAuthLoginHandoff: async () => ({ state: "nonce", challenge: "chal" }),
}));
const installed = vi.hoisted(() => ({ id: "app.lesefluss" }));
vi.mock("@capacitor/app", () => ({ App: { getInfo: async () => ({ id: installed.id }) } }));

const { isAuthCallbackUrl } = await import("../app-variant");
const { isLabsUnlocked, isNewReaderOn, setNewReaderOn } = await import("../reader-labs");
const { isPushSupported } = await import("../push");
const { openBrowserSignIn } = await import("../sync/browser-sign-in");

const NEW_READER_KEY = "lesefluss:labs-new-reader";
const legacyAll: ReaderFlags = {
	v: 1,
	readerDefault: "new",
	legacy: { contentHashes: ["hash-old"], originKeyPrefixes: [] },
};

beforeEach(() => {
	localStorage.clear();
	vi.stubEnv("DEV", false);
	vi.stubEnv("VITE_APP_VARIANT", "");
	installed.id = "app.lesefluss";
	browserOpen.mockReset();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe("a release build (LESE-134.9)", () => {
	it("keeps the labs lock and the new reader off by default", () => {
		expect(isLabsUnlocked()).toBe(false);
		expect(isNewReaderOn()).toBe(false);
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		expect(isNewReaderOn()).toBe(false);
	});

	it("turns the reader off by removing the stored flag, as before", () => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		setNewReaderOn(true);
		expect(isNewReaderOn()).toBe(true);
		setNewReaderOn(false);
		expect(localStorage.getItem(NEW_READER_KEY)).toBeNull();
		expect(isNewReaderOn()).toBe(false);
	});

	it("signs in through the release scheme, with push on", async () => {
		expect(isPushSupported()).toBe(true);
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenCalledWith({
			url: "https://sync.test/auth/mobile-callback?state=nonce&challenge=chal",
		});
	});
});

describe("the dev build (LESE-134.9)", () => {
	beforeEach(() => {
		vi.stubEnv("VITE_APP_VARIANT", "dev");
		installed.id = "app.lesefluss.dev";
	});

	it("opens the new reader without the labs unlock", () => {
		expect(isLabsUnlocked()).toBe(true);
		expect(isNewReaderOn()).toBe(true);
	});

	it("keeps the reader off once turned off on this device", () => {
		setNewReaderOn(false);
		expect(localStorage.getItem(NEW_READER_KEY)).toBe("0");
		expect(isNewReaderOn()).toBe(false);
		setNewReaderOn(true);
		expect(isNewReaderOn()).toBe(true);
	});

	it("still lets the remote flag send a book back to the legacy reader", async () => {
		localStorage.setItem("lesefluss:reader-flags", JSON.stringify(legacyAll));
		vi.resetModules();
		const { readerFor } = await import("../reader-flags");
		const old = { contentHash: "hash-old", originKey: null, formatVersion: 2 };
		expect(readerFor("b", old)).toBe("legacy");
		expect(readerFor("b", { ...old, contentHash: "other" })).toBe("new");
	});

	it("signs in through its own scheme and asks the server for it, with push off", async () => {
		expect(isPushSupported()).toBe(false);
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenCalledWith({
			url: "https://sync.test/auth/mobile-callback?state=nonce&challenge=chal&app=dev",
		});
	});
});

describe("a bundle packed by the other Gradle variant (LESE-134.9)", () => {
	it("asks for the scheme of the installed app, not of the bundle marker", async () => {
		vi.stubEnv("VITE_APP_VARIANT", "dev");
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenLastCalledWith({
			url: "https://sync.test/auth/mobile-callback?state=nonce&challenge=chal",
		});

		vi.stubEnv("VITE_APP_VARIANT", "");
		installed.id = "app.lesefluss.dev";
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenLastCalledWith({
			url: "https://sync.test/auth/mobile-callback?state=nonce&challenge=chal&app=dev",
		});
	});

	it("accepts the auth callback on either scheme and nothing else", () => {
		expect(isAuthCallbackUrl("lesefluss://auth-callback?token=t&state=s")).toBe(true);
		expect(isAuthCallbackUrl("lesefluss-dev://auth-callback?token=t&state=s")).toBe(true);
		expect(isAuthCallbackUrl("lesefluss://invite?code=x")).toBe(false);
		expect(isAuthCallbackUrl("https://lesefluss.app/auth-callback")).toBe(false);
	});
});
