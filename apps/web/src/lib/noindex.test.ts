// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isNoindex, robotsTxt } from "./noindex";

describe("noindex", () => {
	it("is on only for LESEFLUSS_NOINDEX=true", () => {
		expect(isNoindex({ LESEFLUSS_NOINDEX: "true" })).toBe(true);
		expect(isNoindex({ LESEFLUSS_NOINDEX: "1" })).toBe(false);
		expect(isNoindex({})).toBe(false);
	});

	it("disallows everything and names no sitemap when on", () => {
		expect(robotsTxt("https://x.test", true)).toBe("User-agent: *\nDisallow: /\n");
		const normal = robotsTxt("https://x.test", false);
		expect(normal).toContain("Allow: /\n");
		expect(normal).toContain("Sitemap: https://x.test/sitemap.xml");
	});
});
