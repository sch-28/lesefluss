import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildMobileDeepLink,
	handoverCodeFor,
	mobileCallbackBase,
	mobileCallbackPath,
} from "./mobile-callback";

const pkce = { hasChallenge: true };
const legacy = { hasChallenge: false };

beforeEach(() => {
	vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "");
	vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("where mobile sign-in hands the credential (LESE-134.9, LESE-272)", () => {
	it("returns a PKCE sign-in to the release app through the verified App Link, never a custom scheme", () => {
		expect(mobileCallbackBase(undefined, pkce)).toBe("https://lesefluss.app/auth/app-callback");
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "true");
		expect(mobileCallbackBase(undefined, pkce)).toBe("https://lesefluss.app/auth/app-callback");
	});

	it("builds the App Link on the site's own origin, lesefluss.app without one", () => {
		vi.stubEnv("BETTER_AUTH_URL", "https://staging.example/api/auth");
		expect(mobileCallbackBase(undefined, pkce)).toBe("https://staging.example/auth/app-callback");
		vi.stubEnv("BETTER_AUTH_URL", "");
		expect(mobileCallbackBase(undefined, pkce)).toBe("https://lesefluss.app/auth/app-callback");
	});

	it("keeps the custom scheme only for the released 2.2 app, which sends no challenge", () => {
		expect(mobileCallbackBase(undefined, legacy)).toBe("lesefluss://auth-callback");
	});

	it("refuses the dev build on a server that does not allow it", () => {
		expect(mobileCallbackBase("dev", pkce)).toBeNull();
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "1");
		expect(mobileCallbackBase("dev", pkce)).toBeNull();
	});

	it("returns to the dev build on a server that allows it, and refuses any other app", () => {
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "true");
		expect(mobileCallbackBase("dev", pkce)).toBe("lesefluss-dev://auth-callback");
		expect(mobileCallbackBase("evil", pkce)).toBeNull();
		expect(mobileCallbackBase("", pkce)).toBeNull();
	});

	it("returns a PKCE sign-in to the desktop app through lesefluss://, and refuses one without a challenge (LESE-126.5)", () => {
		expect(mobileCallbackBase("desktop", pkce)).toBe("lesefluss://auth-callback");
		expect(mobileCallbackBase("desktop", legacy)).toBeNull();
		vi.stubEnv("LESEFLUSS_ALLOW_DEV_APP", "true");
		expect(mobileCallbackBase("desktop", legacy)).toBeNull();
		expect(mobileCallbackBase("Desktop", pkce)).toBeNull();
	});

	it("puts the credential in the fragment of an https link and in the query of a custom scheme", () => {
		expect(
			buildMobileDeepLink("https://lesefluss.app/auth/app-callback", { code: "c k" }, "s+1"),
		).toBe("https://lesefluss.app/auth/app-callback#code=c+k&state=s%2B1");
		expect(buildMobileDeepLink("http://localhost:3000/auth/app-callback", { code: "c" }, "s")).toBe(
			"http://localhost:3000/auth/app-callback#code=c&state=s",
		);
		expect(buildMobileDeepLink("lesefluss-dev://auth-callback", { code: "c k" }, "s+1")).toBe(
			"lesefluss-dev://auth-callback?code=c+k&state=s%2B1",
		);
		expect(buildMobileDeepLink("lesefluss://auth-callback", { token: "t" }, "s")).toBe(
			"lesefluss://auth-callback?token=t&state=s",
		);
	});

	it("keeps state, challenge and app through the sign-in redirect", () => {
		expect(mobileCallbackPath({ state: "a+b", challenge: "c", app: "dev" })).toBe(
			"/auth/mobile-callback?state=a%2Bb&challenge=c&app=dev",
		);
		expect(mobileCallbackPath({})).toBe("/auth/mobile-callback");
	});
});

describe("the code the hand-over page shows (LESE-399)", () => {
	it("is the link's code and state, which the app splits at the dot", () => {
		expect(handoverCodeFor({ code: "c".repeat(43) }, "s-1")).toBe(`${"c".repeat(43)}.s-1`);
	});

	it("is never a legacy session token", () => {
		expect(handoverCodeFor({ token: "session-token" }, "s-1")).toBeUndefined();
	});
});
