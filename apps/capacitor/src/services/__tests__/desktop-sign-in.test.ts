import { beforeEach, describe, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ openExternal: vi.fn(async (_url: string) => {}) }));
vi.mock("../desktop", () => ({ getDesktopBridge: () => desktop }));
vi.mock("../sync/auth-client", () => ({ SYNC_URL: "https://sync.test", syncAuthClient: null }));
const browserOpen = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/browser", () => ({ Browser: { open: browserOpen } }));
vi.mock("../sync/session", () => ({
	beginAuthLoginHandoff: async () => ({ state: "nonce", challenge: "chal" }),
}));
const authTabOpen = vi.hoisted(() => vi.fn());
vi.mock("../sync/auth-tab", () => ({ AuthTab: { open: authTabOpen } }));
// A dev install id must not change the desktop's return.
vi.mock("@capacitor/app", () => ({ App: { getInfo: async () => ({ id: "app.lesefluss.dev" }) } }));

const { authCallbackParams, isAuthCallbackUrl } = await import("../app-variant");
const { openBrowserSignIn } = await import("../sync/browser-sign-in");

beforeEach(() => {
	desktop.openExternal.mockReset();
	desktop.openExternal.mockResolvedValue(undefined);
	browserOpen.mockReset();
	authTabOpen.mockReset();
});

describe("sign-in in the desktop app (LESE-126.5)", () => {
	it("opens the system browser through the shell and asks the server for lesefluss://", async () => {
		await openBrowserSignIn();
		expect(desktop.openExternal).toHaveBeenCalledWith(
			"https://sync.test/auth/mobile-callback?state=nonce&challenge=chal&app=desktop",
		);
		expect(browserOpen).not.toHaveBeenCalled();
		expect(authTabOpen).not.toHaveBeenCalled();
	});

	it("fails the sign-in when the shell could not open a browser", async () => {
		desktop.openExternal.mockRejectedValue(new Error("xdg-open failed (exit 3)"));
		await expect(openBrowserSignIn()).rejects.toThrow("xdg-open failed");
	});

	it("reads code and state from the lesefluss:// callback, and ignores a fragment after it", () => {
		const params = authCallbackParams("lesefluss://auth-callback?code=c%2B1&state=s#x");
		expect(params?.get("code")).toBe("c+1");
		expect(params?.get("state")).toBe("s");
	});

	it("reads the callback Windows hands over, with a slash after the host", () => {
		const params = authCallbackParams("lesefluss://auth-callback/?code=c%2B1&state=s#x");
		expect(params?.get("code")).toBe("c+1");
		expect(params?.get("state")).toBe("s");
	});

	it.each([
		"lesefluss://auth-callbackx?code=c&state=s",
		"lesefluss://auth-callback/x?code=c&state=s",
		"lesefluss://invite?code=c",
		"lesefluss-dev://auth-callback?code=c&state=s",
		"https://lesefluss.app/auth/app-callback#code=c&state=s",
		"https://sync.test/auth/app-callback#code=c&state=s",
	])("refuses %s, which the desktop never asked for", (url) => {
		expect(isAuthCallbackUrl(url)).toBe(false);
	});
});
