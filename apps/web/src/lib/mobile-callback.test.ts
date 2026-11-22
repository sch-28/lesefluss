import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMobileDeepLink, mobileCallbackBase, mobileCallbackPath } from "./mobile-callback";

beforeEach(() => {
	vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("where mobile sign-in hands the token (LESE-134.9)", () => {
	it("returns to the release app without an app parameter, whatever the server allows", () => {
		expect(mobileCallbackBase(undefined)).toBe("lesefluss://auth-callback");
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "true");
		expect(mobileCallbackBase(undefined)).toBe("lesefluss://auth-callback");
	});

	it("refuses the dev build on a server that does not allow it", () => {
		expect(mobileCallbackBase("dev")).toBeNull();
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "1");
		expect(mobileCallbackBase("dev")).toBeNull();
	});

	it("returns to the dev build on a server that allows it, and refuses any other app", () => {
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "true");
		expect(mobileCallbackBase("dev")).toBe("lesefluss-dev://auth-callback");
		expect(mobileCallbackBase("evil")).toBeNull();
		expect(mobileCallbackBase("")).toBeNull();
	});

	it("builds the deep link with the token and state", () => {
		expect(buildMobileDeepLink("lesefluss-dev://auth-callback", "t k", "s+1")).toBe(
			"lesefluss-dev://auth-callback?token=t+k&state=s%2B1",
		);
		expect(buildMobileDeepLink("lesefluss://auth-callback", "t", undefined)).toBe(
			"lesefluss://auth-callback?token=t",
		);
	});

	it("keeps state and app through the sign-in redirect", () => {
		expect(mobileCallbackPath({ state: "a+b", app: "dev" })).toBe(
			"/auth/mobile-callback?state=a%2Bb&app=dev",
		);
		expect(mobileCallbackPath({})).toBe("/auth/mobile-callback");
	});
});
