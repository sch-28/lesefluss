import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveAppFile } from "./app-path";

const DIST = path.resolve("/opt/lesefluss/dist");
const files = new Set([path.join(DIST, "index.html"), path.join(DIST, "assets/app.js")]);
const exists = (file: string) => files.has(file);

describe("resolveAppFile", () => {
	it("serves a file that exists in dist/", () => {
		expect(resolveAppFile(DIST, "/assets/app.js", exists)).toBe(path.join(DIST, "assets/app.js"));
	});

	it("falls back to the app for routes and missing files", () => {
		expect(resolveAppFile(DIST, "/tabs/library", exists)).toBeNull();
		expect(resolveAppFile(DIST, "/assets/gone.js", exists)).toBeNull();
	});

	it("normalises every dotted path into dist/ before it looks for a file", () => {
		const seen: string[] = [];
		const record = (file: string) => {
			seen.push(file);
			return true;
		};
		for (const pathname of [
			"/../secret.txt",
			"/assets/../../etc/passwd",
			"/%2e%2e/%2e%2e/etc/passwd",
		]) {
			const file = resolveAppFile(DIST, pathname, record);
			expect(file === null || file.startsWith(DIST + path.sep)).toBe(true);
		}
		expect(seen.every((file) => file.startsWith(DIST + path.sep))).toBe(true);
	});

	it("falls back on a malformed escape instead of throwing", () => {
		expect(resolveAppFile(DIST, "/%ff.js", () => true)).toBeNull();
	});
});
