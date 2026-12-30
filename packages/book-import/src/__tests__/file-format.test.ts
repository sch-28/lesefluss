import { describe, expect, it } from "vitest";
import { decodeXml } from "../utils/encoding";
import { bookFormatForFileName, titleFromFileName } from "../utils/file-format";

describe("bookFormatForFileName", () => {
	it("maps every importable extension", () => {
		expect(bookFormatForFileName("a.txt")).toBe("txt");
		expect(bookFormatForFileName("a.md")).toBe("md");
		expect(bookFormatForFileName("a.epub")).toBe("epub");
		expect(bookFormatForFileName("a.html")).toBe("html");
		expect(bookFormatForFileName("a.htm")).toBe("html");
		expect(bookFormatForFileName("a.pdf")).toBe("pdf");
		expect(bookFormatForFileName("a.fb2")).toBe("fb2");
		expect(bookFormatForFileName("a.fbz")).toBe("fb2");
		expect(bookFormatForFileName("a.fb2.zip")).toBe("fb2");
		expect(bookFormatForFileName("Notes.DOCX")).toBe("docx");
		expect(bookFormatForFileName("a.mobi")).toBe("mobi");
		expect(bookFormatForFileName("a.AZW3")).toBe("mobi");
		expect(bookFormatForFileName("a.azw")).toBe("mobi");
		expect(bookFormatForFileName("a.prc")).toBe("mobi");
		expect(bookFormatForFileName("a.kfx")).toBeNull();
		expect(bookFormatForFileName("photos.zip")).toBeNull();
	});

	it("titles a zipped FB2 without both extensions", () => {
		expect(titleFromFileName("War and Peace.fb2.zip")).toBe("War and Peace");
		expect(titleFromFileName("War and Peace.fbz")).toBe("War and Peace");
	});

	it("ignores extension case", () => {
		expect(bookFormatForFileName("Morning Star.EPub")).toBe("epub");
	});

	it("reads only the last extension", () => {
		expect(bookFormatForFileName("archive.epub.bak")).toBeNull();
		expect(bookFormatForFileName("Vol 1.2.epub")).toBe("epub");
	});

	it("returns null for extensions that name an Object.prototype member", () => {
		expect(bookFormatForFileName("notes.constructor")).toBeNull();
		expect(bookFormatForFileName("notes.__proto__")).toBeNull();
	});

	it("returns null without a usable extension", () => {
		expect(bookFormatForFileName("README")).toBeNull();
		expect(bookFormatForFileName(".epub")).toBeNull();
		expect(bookFormatForFileName("cover.jpg")).toBeNull();
	});
});

describe("decodeXml", () => {
	const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

	it("uses the declared encoding, else UTF-8", () => {
		expect(decodeXml(latin('<?xml version="1.0" encoding="windows-1251"?><a>\xcf</a>'))).toContain(
			"П",
		);
		expect(decodeXml(new TextEncoder().encode("<a>П</a>"))).toBe("<a>П</a>");
	});

	it("lets a byte order mark win over the declaration", () => {
		const bom = new Uint8Array([
			0xef,
			0xbb,
			0xbf,
			...new TextEncoder().encode('<?xml encoding="koi8-r"?><a>П</a>'),
		]);
		expect(decodeXml(bom)).toContain("<a>П</a>");
	});
});
