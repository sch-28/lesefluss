import { describe, expect, it } from "vitest";
import { appCsp, siteCsp } from "./csp";

const ORIGINS = {
	umamiUrl: "https://umami.example",
	betterAuthUrl: "",
	catalogUrl: "https://catalog.lesefluss.app",
	sentryOrigin: "https://o1.ingest.sentry.io",
};

const connectSrcOf = (csp: string) =>
	csp
		.split("; ")
		.find((directive) => directive.startsWith("connect-src "))
		?.slice("connect-src ".length)
		.split(" ");

describe("content security policy", () => {
	it("lets /app reach exactly the fixed S3 providers and nothing wider (LESE-270.7)", () => {
		expect(connectSrcOf(appCsp(ORIGINS))).toEqual([
			"'self'",
			"https://umami.example",
			"https://catalog.lesefluss.app",
			"https://o1.ingest.sentry.io",
			"https://*.r2.cloudflarestorage.com",
			"https://*.backblazeb2.com",
			"https://*.wasabisys.com",
			"https://*.amazonaws.com",
		]);
	});

	it("never opens connect-src to a scheme or to every host", () => {
		for (const csp of [appCsp(ORIGINS), siteCsp(ORIGINS)]) {
			for (const source of connectSrcOf(csp) ?? []) {
				expect(source).not.toMatch(/^(https?:|\*|https?:\/\/\*)$/);
				expect(source).not.toMatch(/^http:/);
			}
		}
	});

	it("keeps the website's connect-src free of the S3 providers", () => {
		expect(connectSrcOf(siteCsp(ORIGINS))).toEqual([
			"'self'",
			"https://umami.example",
			"https://catalog.lesefluss.app",
			"https://o1.ingest.sentry.io",
		]);
	});
});
