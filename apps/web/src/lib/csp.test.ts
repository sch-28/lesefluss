import { describe, expect, it } from "vitest";
import { EXPORT_FONT_SOURCE } from "../../../../packages/core/src/export-fonts";
import { OPEN_LIBRARY_CONNECT_SRC } from "../../../../packages/core/src/open-library";
import { WEB_S3_CONNECT_SRC } from "../../../../packages/core/src/web-storage-hosts";
import { WIKIPEDIA_SUMMARY_SOURCE } from "../../../../packages/core/src/wikipedia";
import { appCsp, cspOriginsFromEnv, siteCsp } from "./csp";
import { storageOriginFromEnv } from "./storage/s3-config";

const ORIGINS = {
	umamiUrl: "https://umami.example",
	betterAuthUrl: "",
	catalogUrl: "https://catalog.lesefluss.app",
	sentryOrigin: "https://o1.ingest.sentry.io",
	storageOrigin: "",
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
			EXPORT_FONT_SOURCE,
			WIKIPEDIA_SUMMARY_SOURCE,
			...OPEN_LIBRARY_CONNECT_SRC,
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

	it("lets /app reach exactly the configured object store, for Hetzner and the old R2 env (LESE-353)", () => {
		const hetzner = storageOriginFromEnv({
			S3_ENDPOINT: "https://fsn1.your-objectstorage.com",
			S3_REGION: "fsn1",
			S3_BUCKET: "lesefluss",
		});
		expect(hetzner).toBe("https://lesefluss.fsn1.your-objectstorage.com");
		const hetznerPath = storageOriginFromEnv({
			S3_ENDPOINT: "https://fsn1.your-objectstorage.com",
			S3_REGION: "fsn1",
			S3_BUCKET: "lesefluss",
			S3_ADDRESSING: "path",
		});
		expect(hetznerPath).toBe("https://fsn1.your-objectstorage.com");
		const r2 = storageOriginFromEnv({
			R2_ACCOUNT_ID: "acct",
			R2_BUCKET: "images",
		});
		expect(r2).toBe("https://acct.r2.cloudflarestorage.com");
		expect(storageOriginFromEnv({})).toBe("");
		expect(
			storageOriginFromEnv({
				S3_ENDPOINT: "http://evil.example",
				S3_REGION: "x",
				S3_BUCKET: "abc",
			}),
		).toBe("");
		for (const origin of [hetzner, hetznerPath, r2]) {
			const sources = connectSrcOf(appCsp({ ...ORIGINS, storageOrigin: origin })) ?? [];
			expect(sources).toEqual([
				...(connectSrcOf(appCsp(ORIGINS)) ?? []).slice(0, 4),
				origin,
				...WEB_S3_CONNECT_SRC,
				EXPORT_FONT_SOURCE,
				WIKIPEDIA_SUMMARY_SOURCE,
				...OPEN_LIBRARY_CONNECT_SRC,
			]);
			expect(sources.filter((source) => source.includes("your-objectstorage.com"))).toEqual(
				origin.includes("your-objectstorage.com") ? [origin] : [],
			);
		}
		expect(connectSrcOf(siteCsp({ ...ORIGINS, storageOrigin: hetzner }))).not.toContain(hetzner);
	});

	it("reads the build env the way vite.config.ts uses it: the store from S3_*, a warning for a half-set env (LESE-354)", () => {
		const hetzner = {
			S3_ENDPOINT: "https://fsn1.your-objectstorage.com",
			S3_REGION: "fsn1",
			S3_BUCKET: "lesefluss",
			SENTRY_DSN: "https://key@o1.ingest.sentry.io/2",
		};
		const built = cspOriginsFromEnv(hetzner);
		expect(built).toEqual({
			origins: {
				umamiUrl: "",
				betterAuthUrl: "",
				catalogUrl: "https://catalog.lesefluss.app",
				sentryOrigin: "https://o1.ingest.sentry.io",
				storageOrigin: "https://lesefluss.fsn1.your-objectstorage.com",
			},
			storageEnvIncomplete: false,
		});
		expect(connectSrcOf(appCsp(built.origins))).toContain(
			"https://lesefluss.fsn1.your-objectstorage.com",
		);
		expect(cspOriginsFromEnv({ ...hetzner, S3_REGION: "" })).toMatchObject({
			origins: { storageOrigin: "" },
			storageEnvIncomplete: true,
		});
		expect(cspOriginsFromEnv({ S3_ENDPOINT: "", R2_BUCKET: "" }).storageEnvIncomplete).toBe(false);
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

	it("lets /app fetch export fonts from jsDelivr only, never the website (LESE-297.5)", () => {
		expect(EXPORT_FONT_SOURCE).toBe("https://cdn.jsdelivr.net/fontsource/fonts/");
		expect(connectSrcOf(appCsp(ORIGINS))).toContain(EXPORT_FONT_SOURCE);
		expect(connectSrcOf(siteCsp(ORIGINS))).not.toContain(EXPORT_FONT_SOURCE);
	});

	it("lets /app reach Open Library's search, works and covers only, never the website (LESE-133)", () => {
		expect(OPEN_LIBRARY_CONNECT_SRC).toEqual([
			"https://openlibrary.org/search.json",
			"https://openlibrary.org/works/",
			"https://covers.openlibrary.org/b/id/",
			"https://archive.org/download/",
			"https://*.archive.org",
		]);
		expect(connectSrcOf(appCsp(ORIGINS))).toEqual(
			expect.arrayContaining([...OPEN_LIBRARY_CONNECT_SRC]),
		);
		for (const source of OPEN_LIBRARY_CONNECT_SRC)
			expect(connectSrcOf(siteCsp(ORIGINS))).not.toContain(source);
	});

	it("lets /app fetch Wikipedia page summaries only, never the website (LESE-132)", () => {
		expect(WIKIPEDIA_SUMMARY_SOURCE).toBe("https://*.wikipedia.org/api/rest_v1/page/summary/");
		expect(connectSrcOf(appCsp(ORIGINS))).toContain(WIKIPEDIA_SUMMARY_SOURCE);
		expect(connectSrcOf(siteCsp(ORIGINS))).not.toContain(WIKIPEDIA_SUMMARY_SOURCE);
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
