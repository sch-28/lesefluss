import { describe, expect, it } from "vitest";
import { WEB_S3_CONNECT_SRC } from "../../../../packages/core/src/web-storage-hosts";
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
			...WEB_S3_CONNECT_SRC,
		]);
		expect(connectSrcOf(appCsp(ORIGINS))).toEqual(
			expect.arrayContaining([
				"https://*.r2.cloudflarestorage.com",
				"https://*.backblazeb2.com",
				"https://*.wasabisys.com",
				"https://*.s3.eu-west-1.amazonaws.com",
			]),
		);
	});

	it("opens AWS for S3 only, never every AWS service", () => {
		const aws = (connectSrcOf(appCsp(ORIGINS)) ?? []).filter((s) => s.endsWith("amazonaws.com"));
		expect(aws).not.toContain("https://*.amazonaws.com");
		for (const source of aws) {
			expect(source).toMatch(/^https:\/\/(\*\.)?s3\.(dualstack\.)?([a-z0-9-]+\.)?amazonaws\.com$/);
		}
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
