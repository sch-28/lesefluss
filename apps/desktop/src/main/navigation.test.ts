import { describe, expect, it } from "vitest";
import { isAppNavigation, isWebUrl } from "./navigation";

describe("isAppNavigation", () => {
	it("keeps the app's own origin in the window", () => {
		expect(isAppNavigation("app://localhost/tabs/library", "app://localhost", undefined)).toBe(
			true,
		);
	});

	it("sends everything else out, lookalikes included", () => {
		for (const url of [
			"https://lesefluss.app/",
			"app://localhost.evil/",
			"app://evil/",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"not a url",
		]) {
			expect(isAppNavigation(url, "app://localhost", undefined)).toBe(false);
		}
	});

	it("allows the dev server only in a dev run", () => {
		expect(
			isAppNavigation("http://localhost:3001/x", "app://localhost", "http://localhost:3001"),
		).toBe(true);
		expect(
			isAppNavigation("http://localhost:3002/x", "app://localhost", "http://localhost:3001"),
		).toBe(false);
	});
});

describe("isWebUrl", () => {
	it("hands only web pages to the system browser", () => {
		expect(isWebUrl("https://example.com")).toBe(true);
		expect(isWebUrl("file:///etc/passwd")).toBe(false);
		expect(isWebUrl("lesefluss://x")).toBe(false);
	});
});
