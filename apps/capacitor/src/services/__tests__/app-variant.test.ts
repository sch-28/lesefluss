import type { ReaderFlags } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authTab = vi.hoisted(() => ({
	open: vi.fn(async (_options: unknown) => ({ opened: true })),
	addListener: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
	registerPlugin: () => authTab,
}));
vi.mock("../sync/auth-client", () => ({ SYNC_URL: "https://sync.test", syncAuthClient: null }));
const browserOpen = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/browser", () => ({ Browser: { open: browserOpen } }));
vi.mock("../sync/session", () => ({
	beginAuthLoginHandoff: async () => ({ state: "nonce", challenge: "chal" }),
}));
const installed = vi.hoisted(() => ({ id: "app.lesefluss" }));
vi.mock("@capacitor/app", () => ({ App: { getInfo: async () => ({ id: installed.id }) } }));

const { authCallbackParams, isAuthCallbackUrl } = await import("../app-variant");
const { isLabsUnlocked, isNewReaderOn, setNewReaderOn } = await import("../reader-labs");
const { isPushSupported } = await import("../push");
const { onAuthTabResult, openBrowserSignIn } = await import("../sync/browser-sign-in");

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
	authTab.open.mockReset();
	authTab.open.mockResolvedValue({ opened: false });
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

	it("signs in without the dev app parameter, with push on", async () => {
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
	it("asks for the return of the installed app, not of the bundle marker", async () => {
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

	it("accepts the dev scheme and the App Link callback, and refuses lesefluss:// (LESE-272)", () => {
		expect(isAuthCallbackUrl("lesefluss-dev://auth-callback?code=c&state=s")).toBe(true);
		expect(isAuthCallbackUrl("lesefluss://auth-callback?code=c&state=s")).toBe(false);
		expect(isAuthCallbackUrl("lesefluss://auth-callback?token=t&state=s")).toBe(false);
		expect(isAuthCallbackUrl("lesefluss-dev://auth-callbackx?code=c&state=s")).toBe(false);
		expect(isAuthCallbackUrl("lesefluss://invite?code=x")).toBe(false);
	});
});

describe("the App Link sign-in callback (LESE-272)", () => {
	it("reads code and state from the fragment of the exact callback on our origin", () => {
		for (const origin of ["https://lesefluss.app", "https://sync.test"]) {
			const params = authCallbackParams(`${origin}/auth/app-callback#code=c%2B1&state=s`);
			expect(params?.get("code")).toBe("c+1");
			expect(params?.get("state")).toBe("s");
		}
	});

	it("reads them from the query when the fallback page's intent carried them", () => {
		const params = authCallbackParams("https://lesefluss.app/auth/app-callback?code=c&state=s");
		expect(params?.get("code")).toBe("c");
	});

	it("reads the dev scheme's query, and ignores a fragment after it", () => {
		const params = authCallbackParams("lesefluss-dev://auth-callback?code=c&state=s#x");
		expect(params?.get("state")).toBe("s");
	});

	it.each([
		"https://lesefluss.app.evil.com/auth/app-callback#code=c&state=s",
		"https://evil.example/auth/app-callback#code=c&state=s",
		"https://lesefluss.app/auth/app-callbackx#code=c&state=s",
		"https://lesefluss.app/auth/app-callback/x#code=c&state=s",
		"https://lesefluss.app/auth/mobile-callback#code=c&state=s",
		"http://lesefluss.app/auth/app-callback#code=c&state=s",
		"https://lesefluss.app:8443/auth/app-callback#code=c&state=s",
		"not a url",
	])("refuses %s", (url) => {
		expect(authCallbackParams(url)).toBeNull();
	});
});

describe("opening the sign-in (LESE-272)", () => {
	const SIGN_IN = "https://sync.test/auth/mobile-callback?state=nonce&challenge=chal";

	it("opens an Auth Tab that returns through the App Link on our origin", async () => {
		authTab.open.mockResolvedValue({ opened: true });
		await openBrowserSignIn();
		expect(authTab.open).toHaveBeenCalledWith({
			url: SIGN_IN,
			redirectHost: "sync.test",
			redirectPath: "/auth/app-callback",
		});
		expect(browserOpen).not.toHaveBeenCalled();
	});

	it("falls back to a Custom Tab when the browser has no Auth Tab or it fails", async () => {
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenLastCalledWith({ url: SIGN_IN });
		authTab.open.mockRejectedValue(new Error("no activity"));
		await openBrowserSignIn();
		expect(browserOpen).toHaveBeenCalledTimes(2);
	});

	it("never opens an Auth Tab for the dev app, which returns through its scheme", async () => {
		installed.id = "app.lesefluss.dev";
		authTab.open.mockResolvedValue({ opened: true });
		await openBrowserSignIn();
		expect(authTab.open).not.toHaveBeenCalled();
		expect(browserOpen).toHaveBeenCalledWith({ url: `${SIGN_IN}&app=dev` });
	});

	it("hands a finished tab's callback on and does nothing for a cancelled one", async () => {
		const handle = vi.fn();
		await onAuthTabResult({ status: "ok", url: "https://sync.test/auth/app-callback#c" }, handle);
		expect(handle).toHaveBeenCalledWith("https://sync.test/auth/app-callback#c");
		await onAuthTabResult({ status: "canceled" }, handle);
		expect(handle).toHaveBeenCalledTimes(1);
		expect(browserOpen).not.toHaveBeenCalled();
	});

	it("restarts in a Custom Tab when the browser could not verify the App Link, and stays there", async () => {
		// A fresh module: the fallback is kept for the rest of the run.
		vi.resetModules();
		const fresh = await import("../sync/browser-sign-in");
		authTab.open.mockResolvedValue({ opened: true });
		await fresh.onAuthTabResult({ status: "verification-failed" }, vi.fn());
		expect(browserOpen).toHaveBeenCalledWith({ url: SIGN_IN });
		await fresh.openBrowserSignIn();
		expect(authTab.open).not.toHaveBeenCalled();
		expect(browserOpen).toHaveBeenCalledTimes(2);
	});
});
