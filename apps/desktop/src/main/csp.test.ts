import { describe, expect, it } from "vitest";
import { buildAppCsp } from "./csp";

const directive = (csp: string, name: string) =>
	csp.split("; ").find((part) => part.startsWith(`${name} `)) ?? "";

describe("buildAppCsp", () => {
	const csp = buildAppCsp({
		syncUrl: "https://lesefluss.app/",
		catalogUrl: "https://catalog.lesefluss.app",
	});

	it("lets the app reach its book files, the sync server, the catalog and R2, and nothing else", () => {
		expect(directive(csp, "connect-src")).toBe(
			"connect-src 'self' original: https://lesefluss.app https://catalog.lesefluss.app https://*.r2.cloudflarestorage.com",
		);
	});

	it("loads scripts only from the app itself", () => {
		expect(directive(csp, "script-src")).not.toMatch(/https?:|'unsafe-inline'/);
		expect(directive(csp, "object-src")).toBe("object-src 'none'");
		expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
	});

	it("drops an origin that does not parse instead of widening the policy", () => {
		const loose = buildAppCsp({ syncUrl: "", catalogUrl: "not a url" });
		expect(directive(loose, "connect-src")).toBe(
			"connect-src 'self' original: https://*.r2.cloudflarestorage.com",
		);
	});
});
