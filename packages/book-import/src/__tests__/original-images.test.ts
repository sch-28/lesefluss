import { describe, expect, it } from "vitest";
import { loadOriginalImages } from "../parsers/original-images";

describe("reading images back from a book's original", () => {
	it.each(["html", "txt", "pdf", "cbz", "md"])("has nothing to read for %s", async (format) => {
		expect(await loadOriginalImages(format, new ArrayBuffer(8), ["img-1"])).toBeNull();
	});
});
