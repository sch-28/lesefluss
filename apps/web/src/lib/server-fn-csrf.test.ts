// @vitest-environment node
import { isCsrfRequestAllowed } from "@tanstack/react-start";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isAllowedServerFnOrigin } from "./server-fn-csrf";
import { serverFnCsrfOptions } from "./server-fn-csrf-options";

afterEach(() => {
	vi.unstubAllEnvs();
});

const behindProxy = new Request("http://lesefluss-web:3000/_serverFn/abc", { method: "POST" });

describe("server function CSRF origin", () => {
	test("accepts the public origin although the proxy hands the app an internal URL", () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
		expect(isAllowedServerFnOrigin("https://lesefluss.app", behindProxy)).toBe(true);
	});

	test("accepts the public origin when only the scheme differs", () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app/");
		const http = new Request("http://lesefluss.app/_serverFn/abc", { method: "POST" });
		expect(isAllowedServerFnOrigin("https://lesefluss.app", http)).toBe(true);
	});

	test("still accepts the request's own origin", () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
		expect(isAllowedServerFnOrigin("http://lesefluss-web:3000", behindProxy)).toBe(true);
	});

	test("refuses foreign origins, the app's and the extension's included", () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
		for (const origin of [
			"https://evil.example",
			"https://lesefluss.app.evil.example",
			"http://lesefluss.app",
			"capacitor://localhost",
			"https://localhost",
			"chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			"null",
		]) {
			expect(isAllowedServerFnOrigin(origin, behindProxy)).toBe(false);
		}
	});

	test("dev origins pass only outside production", () => {
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
		vi.stubEnv("NODE_ENV", "development");
		expect(isAllowedServerFnOrigin("http://localhost:3001", behindProxy)).toBe(true);
		vi.stubEnv("NODE_ENV", "production");
		expect(isAllowedServerFnOrigin("http://localhost:3001", behindProxy)).toBe(false);
	});
});

describe("server function CSRF middleware options", () => {
	type Ctx = Parameters<typeof isCsrfRequestAllowed>[1];
	const call = (headers: Record<string, string>) =>
		isCsrfRequestAllowed(serverFnCsrfOptions, {
			request: new Request("http://lesefluss-web:3000/_serverFn/abc", { method: "POST", headers }),
			handlerType: "serverFn",
		} as Ctx);

	test("passes the public origin behind the proxy and refuses everything else", async () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("BETTER_AUTH_URL", "https://lesefluss.app");
		expect(await call({ origin: "https://lesefluss.app" })).toBe(true);
		expect(await call({ referer: "https://lesefluss.app/library" })).toBe(true);
		expect(await call({ origin: "https://evil.example" })).toBe(false);
		expect(await call({ "sec-fetch-site": "cross-site", origin: "https://lesefluss.app" })).toBe(
			false,
		);
		expect(await call({})).toBe(false);
	});

	test("only server functions are checked", () => {
		expect(serverFnCsrfOptions.filter({ handlerType: "serverFn" })).toBe(true);
		expect(serverFnCsrfOptions.filter({ handlerType: "router" })).toBe(false);
	});
});
