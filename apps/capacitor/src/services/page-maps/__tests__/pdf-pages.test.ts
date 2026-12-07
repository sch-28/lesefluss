import { describe, expect, it } from "vitest";
import { isReadInPages } from "../../page-books";
import { pdfPagesOf } from "../use-pdf-pages";

describe("a text PDF read as Pages (LESE-300)", () => {
	it("counts the PDF's pages, unlinked ones too, and names the page a word is on", () => {
		const pages = pdfPagesOf({
			starts: [null, 20, 120, null, 400],
			status: ["unlinked", "lead", "lead", "unlinked", "aligned"],
		});
		expect(pages.pageCount).toBe(5);
		expect(pages.pageOf(0)).toBe(0);
		expect(pages.pageOf(20)).toBe(1);
		expect(pages.pageOf(130)).toBe(2);
		expect(pages.pageOf(450)).toBe(4);
	});

	it("takes a PDF's page sitting without words for one read in pages, and no text sitting", () => {
		const pdf = { positionUnit: "word", fileFormat: "pdf" };
		const pageSitting = { mode: "page", wordsRead: 0, wpmAvg: null };
		expect(isReadInPages(pdf, pageSitting)).toBe(true);
		expect(isReadInPages(pdf, { mode: "page", wordsRead: 240, wpmAvg: 240 })).toBe(false);
		expect(isReadInPages(pdf, { mode: "scroll", wordsRead: 0, wpmAvg: null })).toBe(false);
		expect(isReadInPages({ positionUnit: "word", fileFormat: "epub" }, pageSitting)).toBe(false);
		expect(isReadInPages({ positionUnit: "page", fileFormat: "cbz" }, { ...pageSitting })).toBe(
			true,
		);
	});
});
