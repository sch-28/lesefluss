import { afterEach, describe, expect, it, vi } from "vitest";
import { textPageSvg } from "../comic/fxl-cover";
import { FXL_FRAME_CSP } from "../comic/fxl-page";
import { epubFormatParser } from "../parsers/epub-format";
import { buildEpub } from "../test-fixtures/build-epub";

const renderTextPageCover = vi.hoisted(() => vi.fn(async () => "data:image/webp;base64,AAAA"));
vi.mock("../comic/fxl-cover", async (original) => ({
	...(await original<typeof import("../comic/fxl-cover")>()),
	renderTextPageCover,
}));

afterEach(() => {
	renderTextPageCover.mockClear();
});

const textBook = (first: string) =>
	buildEpub({
		title: "Picture book",
		opfDir: "OEBPS",
		extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
		chapters: [
			{
				id: "p1",
				href: "xhtml/p1.xhtml",
				head: '<meta name="viewport" content="width=800, height=1100"/>',
				body: first,
			},
		],
	});

describe("the cover of a fixed-layout EPUB whose first page is text", () => {
	it("is that page drawn from its sanitized document at its own size", async () => {
		const bytes = await textBook("<h1>Once upon a time</h1>");
		const payload = await epubFormatParser.parse({ kind: "bytes", bytes, fileName: "t.epub" });
		expect(payload.coverImage).toBe("data:image/webp;base64,AAAA");
		expect(renderTextPageCover).toHaveBeenCalledOnce();
		const [html, size] = renderTextPageCover.mock.calls[0] as unknown as [string, unknown];
		expect(html).toContain("<h1>Once upon a time</h1>");
		expect(html).toContain(FXL_FRAME_CSP);
		expect(size).toEqual({ width: 800, height: 1100 });
	});

	it("is none when the page cannot be drawn", async () => {
		renderTextPageCover.mockResolvedValueOnce(null as never);
		const bytes = await textBook("<p>Text</p>");
		const payload = await epubFormatParser.parse({ kind: "bytes", bytes, fileName: "t.epub" });
		expect(payload.coverImage).toBeNull();
	});
});

describe("textPageSvg", () => {
	it("puts the page in a foreignObject on white paper, without its CSP meta", () => {
		const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FXL_FRAME_CSP}"><style>h1{color:red}</style></head><body><h1>Title &amp; more</h1></body></html>`;
		const svg = textPageSvg(html, { width: 800, height: 1100 }, new DOMParser());
		const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
		expect(doc.querySelector("parsererror")).toBeNull();
		const root = doc.documentElement;
		expect([root.getAttribute("width"), root.getAttribute("height")]).toEqual(["800", "1100"]);
		expect(root.querySelector("rect")?.getAttribute("fill")).toBe("#ffffff");
		const object = root.querySelector("foreignObject");
		expect(object?.getAttribute("width")).toBe("800");
		expect(svg).not.toContain("Content-Security-Policy");
		expect(svg).toContain("<style>h1{color:red}</style>");
		expect(svg).toContain("Title &amp; more");
		expect(svg).toContain('xmlns="http://www.w3.org/1999/xhtml"');
	});
});
