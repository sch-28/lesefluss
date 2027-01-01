import { describe, expect, it } from "vitest";
import { buildAppCsp } from "./csp";

const directive = (csp: string, name: string) =>
	csp.split("; ").find((part) => part.startsWith(`${name} `)) ?? "";

describe("buildAppCsp", () => {
	const csp = buildAppCsp({
		syncUrl: "https://lesefluss.app/",
		catalogUrl: "https://catalog.lesefluss.app",
		storageOrigin: "https://lesefluss.fsn1.your-objectstorage.com",
	});

	it("lets the app reach its book files, the sync server, the catalog, the object store, the export fonts and Wikipedia's summary path, and nothing else", () => {
		expect(directive(csp, "connect-src")).toBe(
			"connect-src 'self' original: https://lesefluss.app https://catalog.lesefluss.app https://lesefluss.fsn1.your-objectstorage.com https://cdn.jsdelivr.net/fontsource/fonts/ https://*.wikipedia.org/api/rest_v1/page/summary/ https://openlibrary.org/search.json https://openlibrary.org/works/ https://covers.openlibrary.org/b/id/ https://archive.org/download/ https://*.archive.org",
		);
	});

	it("takes exactly the configured store, for R2 as for Hetzner (LESE-353)", () => {
		const r2 = buildAppCsp({
			syncUrl: "https://lesefluss.app/",
			catalogUrl: "https://catalog.lesefluss.app",
			storageOrigin: "https://acct.r2.cloudflarestorage.com",
		});
		expect(directive(r2, "connect-src")).toBe(
			"connect-src 'self' original: https://lesefluss.app https://catalog.lesefluss.app https://acct.r2.cloudflarestorage.com https://cdn.jsdelivr.net/fontsource/fonts/ https://*.wikipedia.org/api/rest_v1/page/summary/ https://openlibrary.org/search.json https://openlibrary.org/works/ https://covers.openlibrary.org/b/id/ https://archive.org/download/ https://*.archive.org",
		);
	});

	it("drops a store origin that is a wildcard or not https instead of widening the policy", () => {
		for (const storageOrigin of [
			"https://*.your-objectstorage.com",
			"https://x;frame-ancestors",
			"https://x,y",
			"http://store.example",
			"https:",
			"",
		]) {
			const loose = buildAppCsp({ syncUrl: "", catalogUrl: "", storageOrigin });
			expect(directive(loose, "connect-src")).toBe(
				"connect-src 'self' original: https://cdn.jsdelivr.net/fontsource/fonts/ https://*.wikipedia.org/api/rest_v1/page/summary/ https://openlibrary.org/search.json https://openlibrary.org/works/ https://covers.openlibrary.org/b/id/ https://archive.org/download/ https://*.archive.org",
			);
		}
	});

	it("loads scripts only from the app itself", () => {
		expect(directive(csp, "script-src")).not.toMatch(/https?:|'unsafe-inline'/);
		expect(directive(csp, "object-src")).toBe("object-src 'none'");
		expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
	});

	it("drops an origin that does not parse instead of widening the policy", () => {
		const loose = buildAppCsp({ syncUrl: "", catalogUrl: "not a url", storageOrigin: "not a url" });
		expect(directive(loose, "connect-src")).toBe(
			"connect-src 'self' original: https://cdn.jsdelivr.net/fontsource/fonts/ https://*.wikipedia.org/api/rest_v1/page/summary/ https://openlibrary.org/search.json https://openlibrary.org/works/ https://covers.openlibrary.org/b/id/ https://archive.org/download/ https://*.archive.org",
		);
	});
});
