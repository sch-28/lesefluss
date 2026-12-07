import { afterEach, describe, expect, it, vi } from "vitest";
import {
	getTrustedAuthOrigins,
	isAllowedCorsOrigin,
	isAllowedExtensionOrigin,
	isAllowedExtensionRedirectUri,
} from "./allowed-origins";

const chromeId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
// Firefox internal extension origin uses the addon UUID; the identity redirect
// URI host is a 40-char SHA-1 hash derived from the addon ID.
const firefoxId = "12345678-1234-1234-1234-123456789abc";
const firefoxRedirectHost = "0123456789abcdef0123456789abcdef01234567";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("extension redirect URI allowlist", () => {
	it("accepts browser-generated extension redirect URIs only", () => {
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/`)).toBe(true);
		expect(
			isAllowedExtensionRedirectUri(`https://${firefoxRedirectHost}.extensions.allizom.org/`),
		).toBe(true);
	});

	it("rejects redirect URIs with wrong hosts or extra URL parts", () => {
		expect(isAllowedExtensionRedirectUri("https://example.chromiumapp.org/")).toBe(false);
		expect(isAllowedExtensionRedirectUri("https://bad-uuid.extensions.allizom.org/")).toBe(false);
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.evil.chromiumapp.org/`)).toBe(false);
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/callback`)).toBe(
			false,
		);
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/?x=1`)).toBe(false);
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/#frag`)).toBe(false);
		expect(isAllowedExtensionRedirectUri(`http://${chromeId}.chromiumapp.org/`)).toBe(false);
	});
});

describe("extension CORS origin allowlist", () => {
	it("accepts extension origins separately from redirect URIs", () => {
		expect(isAllowedExtensionOrigin(`chrome-extension://${chromeId}`)).toBe(true);
		expect(isAllowedExtensionOrigin(`moz-extension://${firefoxId}`)).toBe(true);
		expect(isAllowedCorsOrigin(`chrome-extension://${chromeId}`)).toBe(true);
		expect(isAllowedCorsOrigin(`moz-extension://${firefoxId}`)).toBe(true);
	});

	it("does not treat redirect URI hostnames as CORS extension origins", () => {
		expect(isAllowedExtensionOrigin(`https://${chromeId}.chromiumapp.org`)).toBe(false);
		expect(isAllowedExtensionOrigin(`https://${firefoxRedirectHost}.extensions.allizom.org`)).toBe(
			false,
		);
	});

	it("rejects malformed extension origins", () => {
		expect(isAllowedCorsOrigin("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaz")).toBe(false);
		expect(isAllowedCorsOrigin("moz-extension://bad-uuid")).toBe(false);
	});

	it("requires configured extension IDs in production", () => {
		vi.stubEnv("NODE_ENV", "production");
		expect(isAllowedCorsOrigin(`chrome-extension://${chromeId}`)).toBe(false);
		vi.stubEnv("LESEFLUSS_CHROME_EXTENSION_IDS", chromeId);
		expect(isAllowedCorsOrigin(`chrome-extension://${chromeId}`)).toBe(true);
	});
});

describe("production extension redirect URI allowlist", () => {
	it("requires configured extension IDs in production", () => {
		vi.stubEnv("NODE_ENV", "production");
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/`)).toBe(false);
		vi.stubEnv("LESEFLUSS_CHROME_EXTENSION_IDS", chromeId);
		expect(isAllowedExtensionRedirectUri(`https://${chromeId}.chromiumapp.org/`)).toBe(true);
	});
});

describe("better-auth trusted origins (LESE-249)", () => {
	// A DOM test environment drops `origin` from a Request's headers.
	const fromOrigin = (origin: string) =>
		({ headers: new Map([["origin", origin]]) }) as unknown as Request;

	it("lists only http(s) origins, so no custom scheme passes as a redirect prefix", () => {
		const trusted = getTrustedAuthOrigins();
		expect(trusted).toContain("https://localhost");
		expect(trusted.every((origin) => /^https?:\/\//.test(origin))).toBe(true);
	});

	it("adds an allowed extension origin and nothing else from the request", () => {
		vi.stubEnv("LESEFLUSS_CHROME_EXTENSION_IDS", chromeId);
		expect(getTrustedAuthOrigins(fromOrigin(`chrome-extension://${chromeId}`))).toContain(
			`chrome-extension://${chromeId}`,
		);
		expect(getTrustedAuthOrigins(fromOrigin("lesefluss://"))).not.toContain("lesefluss://");
	});

	it("keeps the app schemes allowed for CORS", () => {
		expect(isAllowedCorsOrigin("capacitor://localhost")).toBe(true);
		expect(isAllowedCorsOrigin("https://localhost")).toBe(true);
		expect(isAllowedCorsOrigin("lesefluss://")).toBe(true);
	});

	it("lets the desktop app's page call the API but never trusts it as a redirect (LESE-126)", () => {
		expect(isAllowedCorsOrigin("app://localhost")).toBe(true);
		expect(isAllowedCorsOrigin("app://localhost.evil")).toBe(false);
		expect(isAllowedCorsOrigin("app://evil")).toBe(false);
		expect(getTrustedAuthOrigins()).not.toContain("app://localhost");
		expect(getTrustedAuthOrigins(fromOrigin("app://localhost"))).not.toContain("app://localhost");
	});

	it("trusts the desktop app's origin for its password sign-in POST only (LESE-387)", () => {
		// The test DOM's Request drops a forbidden origin header.
		const request = (url: string, origin: string, method = "POST") =>
			({ url, method, headers: new Map([["origin", origin]]) }) as unknown as Request;
		const signIn = "https://lesefluss.test/api/auth/sign-in/email";
		expect(getTrustedAuthOrigins(request(signIn, "app://localhost"))).toContain("app://localhost");
		expect(getTrustedAuthOrigins(request(signIn, "app://localhost.evil"))).not.toContain(
			"app://localhost.evil",
		);
		expect(getTrustedAuthOrigins(request(signIn, "app://localhost", "GET"))).not.toContain(
			"app://localhost",
		);
		for (const path of [
			"/api/auth/request-password-reset",
			"/api/auth/sign-up/email",
			"/api/auth/send-verification-email",
			"/api/auth/sign-in/email/x",
		]) {
			expect(
				getTrustedAuthOrigins(request(`https://lesefluss.test${path}`, "app://localhost")),
			).not.toContain("app://localhost");
		}
	});
});
