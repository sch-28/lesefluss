// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isSafeStoragePath } from "../storage-path";

describe("which paths a place may name", () => {
	it.each([
		["comics/atlas.pdf", true],
		["a/b c/d.cbz", true],
		["", false],
		["../x.pdf", false],
		["a/./x.pdf", false],
		["a//x.pdf", false],
		["/x.pdf", false],
		["a/%2E%2E/x.pdf", false],
		["a%2Fx%5C..", false],
		["a\\x.pdf", false],
		["file:/etc/passwd", false],
		["https%3A//evil/x", false],
	])("s3 %j is %s", (path, safe) => {
		expect(isSafeStoragePath(path, "s3")).toBe(safe);
	});

	it("checks only an OPDS href's path, the catalog confines the rest", () => {
		expect(isSafeStoragePath("/opds/books/1/file?fmt=pdf", "opds")).toBe(true);
		expect(isSafeStoragePath("/opds/download/12/epub/#entry", "opds")).toBe(true);
		expect(isSafeStoragePath("//evil/x", "opds")).toBe(false);
		expect(isSafeStoragePath("/opds//x/", "opds")).toBe(false);
		expect(isSafeStoragePath("/opds/../admin", "opds")).toBe(false);
		expect(isSafeStoragePath("https://evil/x", "opds")).toBe(false);
	});
});
