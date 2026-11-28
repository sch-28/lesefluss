import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesSource } from "../comic/archive";
import { openFixedLayoutArchive, parseUntrusted, resolvePath } from "../comic/fxl";
import { ZIP_LIMITS } from "../comic/zip";
import { epubFormatParser } from "../parsers/epub-format";
import { runImportPipeline } from "../pipeline";
import {
	buildEpub,
	type EpubFixture,
	type FixtureChapter,
	LANDSCAPE_PNG_BASE64,
} from "../test-fixtures/build-epub";

const NCX_DOCTYPE =
	'<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">';
const PRE_PAGINATED = '<meta property="rendition:layout">pre-paginated</meta>';
const VIEWPORT = '<meta name="viewport" content="width=600, height=800"/>';
const pageDoc = (n: number, body = `<img src="../images/p${n}.png" alt=""/>`): FixtureChapter => ({
	id: `p${n}`,
	href: `xhtml/p${n}.xhtml`,
	body,
});
const images = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		href: `images/p${i + 1}.png`,
		base64: LANDSCAPE_PNG_BASE64,
		mediaType: "image/png",
	}));

const manga = (overrides: Partial<EpubFixture> = {}): EpubFixture => ({
	title: "Manga Volume 1",
	creator: "Mangaka",
	opfDir: "OEBPS",
	extraMetadata: PRE_PAGINATED,
	chapters: [pageDoc(1), pageDoc(2), pageDoc(3)],
	images: images(3),
	...overrides,
});

const open = async (fixture: EpubFixture) =>
	openFixedLayoutArchive(bytesSource(await buildEpub(fixture)), new DOMParser());

const codeOf = async (work: Promise<unknown>) => {
	try {
		await work;
		return "resolved";
	} catch (err) {
		return (err as Error).message;
	}
};

/** A decoder that draws nothing, so the first page can be made the cover where there is no canvas. */
function stubCoverDecoder() {
	vi.stubGlobal("createImageBitmap", async () => ({ width: 10, height: 15, close() {} }));
	vi.stubGlobal(
		"OffscreenCanvas",
		class {
			getContext() {
				return {
					drawImage() {},
					getImageData: (_x: number, _y: number, w: number, h: number) => ({
						data: new Uint8ClampedArray(w * h * 4).fill(255),
					}),
				};
			}
			async convertToBlob({ type }: { type: string }) {
				return new Blob([new Uint8Array(100)], { type });
			}
		},
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("a fixed-layout EPUB of page pictures", () => {
	it("imports as a page book with its title and cover, its pages in spine order", async () => {
		stubCoverDecoder();
		const bytes = await buildEpub(manga({ spineIds: ["p2", "p1", "p3"] }));
		const payload = await epubFormatParser.parse({ kind: "bytes", bytes, fileName: "m.epub" });
		expect(payload).toMatchObject({
			title: "Manga Volume 1",
			author: "Mangaka",
			content: "",
			pageCount: 3,
			pageDirection: null,
			fileFormat: "epub",
			original: { extension: "epub" },
		});
		expect(payload.coverImage).toMatch(/^data:image\//);
		const archive = await open(manga({ spineIds: ["p2", "p1", "p3"] }));
		expect(archive.pages.map((page) => page.name)).toEqual([
			"OEBPS/images/p2.png",
			"OEBPS/images/p1.png",
			"OEBPS/images/p3.png",
		]);
	});

	it("goes through the import pipeline as pages, not text", async () => {
		const bytes = await buildEpub(manga());
		const payload = await runImportPipeline(
			{ kind: "bytes", bytes, fileName: "m.epub" },
			{ bookFormat: {} },
		);
		expect(payload.pageCount).toBe(3);
		expect(payload.markup).toBeUndefined();
	});

	it("reads right to left page progression and the spread hints", async () => {
		const chapters = [pageDoc(1), pageDoc(2), pageDoc(3)].map((chapter, i) => ({
			...chapter,
			spineProperties: ["page-spread-left", "rendition:page-spread-right", undefined][i],
		}));
		const fixture = manga({ chapters, spineAttributes: 'page-progression-direction="rtl"' });
		const archive = await open(fixture);
		expect(archive.direction).toBe("rtl");
		expect(archive.spreadHints).toEqual(["left", "right", null]);
		const payload = await epubFormatParser.parse({
			kind: "bytes",
			bytes: await buildEpub(fixture),
			fileName: "m.epub",
		});
		expect(payload.pageDirection).toBe("rtl");
	});

	it("takes a picture wrapped in SVG", async () => {
		const svg = pageDoc(
			1,
			'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><image xlink:href="../images/p1.png" width="10" height="10"/></svg>',
		);
		const archive = await open(manga({ chapters: [svg], images: images(1) }));
		expect(archive.pages.map((page) => page.name)).toEqual(["OEBPS/images/p1.png"]);
	});

	it("takes a text page with its viewport size beside picture pages", async () => {
		const text = { ...pageDoc(2, "<p>Chapter one</p>"), head: VIEWPORT };
		const withText = manga({ chapters: [pageDoc(1), text, pageDoc(3)] });
		const archive = await open(withText);
		expect(archive.pages.map((page) => page.name)).toEqual([
			"OEBPS/images/p1.png",
			"OEBPS/xhtml/p2.xhtml",
			"OEBPS/images/p3.png",
		]);
		expect([...archive.textPages]).toEqual([[1, { width: 600, height: 800 }]]);
		expect(await archive.pageHtml(1)).toContain("<p>Chapter one</p>");
		await expect(archive.pageHtml(0)).rejects.toThrow(RangeError);
		const bytes = await buildEpub(withText);
		const payload = await epubFormatParser.parse({ kind: "bytes", bytes, fileName: "t.epub" });
		expect(payload.pageCount).toBe(3);
	});

	it("takes a page with two pictures, a caption or live content as a text page", async () => {
		const pages = [
			'<img src="../images/p1.png"/><img src="../images/p2.png"/>',
			'<img src="../images/p1.png"/>Caption',
			'<img src="../images/p1.png"/><video src="v.mp4"></video>',
		];
		for (const body of pages) {
			const archive = await open(manga({ chapters: [{ ...pageDoc(1, body), head: VIEWPORT }] }));
			expect(archive.textPages.has(0)).toBe(true);
		}
	});

	it("keeps a text page without a viewport size, failing only when drawn, unless the package names one", async () => {
		const text = pageDoc(1, "<p>Chapter one</p>");
		const sized = {
			...pageDoc(2, "<p>Chapter two</p>"),
			head: '<meta name="viewport" content="width=500, height=700"/>',
		};
		const unsized = await open(manga({ chapters: [text, sized] }));
		expect(unsized.pages).toHaveLength(2);
		expect(unsized.textPages.get(0)).toEqual({ width: 500, height: 700 });
		expect(await codeOf(unsized.pageHtml(0))).toBe("EPUB_FIXED_LAYOUT");
		await expect(unsized.pageHtml(1)).resolves.toContain("Chapter two");
		const archive = await open(
			manga({
				chapters: [text],
				extraMetadata: `${PRE_PAGINATED}<meta property="rendition:viewport">width=1200, height=1600</meta>`,
			}),
		);
		expect(archive.textPages.get(0)).toEqual({ width: 1200, height: 1600 });
	});

	it("draws a text page with the book's own stylesheet, picture and font inlined", async () => {
		const page = {
			...pageDoc(
				1,
				'<p class="t">Hello</p><img src="../images/p1.png" alt=""/><a href="https://example.invalid/x">link</a>',
			),
			head: `${VIEWPORT}<link rel="stylesheet" href="../css/page.css"/>`,
		};
		const archive = await open(
			manga({
				chapters: [page],
				images: images(1),
				files: [
					{
						href: "css/page.css",
						text: '@font-face{font-family:F;src:url("../fonts/f.woff")} .t{font-family:F;background:url(../images/p1.png)}',
						mediaType: "text/css",
					},
					{ href: "fonts/f.woff", text: "wOFF0000", mediaType: "font/woff" },
				],
			}),
		);
		const html = await archive.pageHtml(0);
		expect(html).toContain('url("data:font/woff;base64,');
		expect(html).toContain('background:url("data:image/png;base64,');
		expect(html).toMatch(/<img alt="" src="data:image\/png;base64,/);
		expect(html).toContain("<span>link</span>");
		expect(html).not.toContain("example.invalid");
	});

	it("refuses a page whose picture is missing, outside the book or not an image", async () => {
		const pages = [
			'<img src="../images/missing.png"/>',
			'<img src="../../../etc/passwd.png"/>',
			'<img src="https://example.invalid/p.png"/>',
			'<img src="/OEBPS/images/p1.png"/>',
			'<img src="../xhtml/p1.xhtml"/>',
		];
		for (const body of pages)
			expect(await codeOf(open(manga({ chapters: [pageDoc(1, body)] })))).toBe("EPUB_FIXED_LAYOUT");
	});

	it("refuses a page document that declares entities, unparsed", async () => {
		const raw = `<?xml version="1.0"?><!DOCTYPE html [<!ENTITY x "boom">]><html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/p1.png"/></body></html>`;
		const chapter = { ...pageDoc(1), raw };
		expect(await codeOf(open(manga({ chapters: [chapter], images: images(1) })))).toBe(
			"EPUB_FIXED_LAYOUT",
		);
	});

	it("reads a page document once however often the spine names it, and caps the spine", async () => {
		const parse = vi.fn((text: string, type: DOMParserSupportedType) =>
			new DOMParser().parseFromString(text, type),
		);
		const repeated = manga({ spineIds: ["p1", "p1", "p1", "p2"] });
		const archive = await openFixedLayoutArchive(bytesSource(await buildEpub(repeated)), {
			parseFromString: parse,
		});
		expect(archive.pages).toHaveLength(4);
		const pageParses = parse.mock.calls.filter(([text]) => text.includes("<img"));
		expect(pageParses).toHaveLength(2);
		const tooMany = manga({ spineIds: Array.from({ length: ZIP_LIMITS.entries + 1 }, () => "p1") });
		expect(await codeOf(open(tooMany))).toBe("IMPORT_TOO_LARGE");
	});

	it("stops at the import deadline", async () => {
		const deadline = {
			check: () => {
				throw new Error("IMPORT_TIMEOUT");
			},
		};
		const source = bytesSource(await buildEpub(manga()));
		expect(await codeOf(openFixedLayoutArchive(source, new DOMParser(), deadline))).toBe(
			"IMPORT_TIMEOUT",
		);
	});

	it("refuses a package whose container points outside the archive", async () => {
		const fixture = manga({
			rootFiles: [
				{
					path: "META-INF/container.xml",
					text: '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="../content.opf"/></rootfiles></container>',
				},
			],
		});
		expect(await codeOf(open(fixture))).toBe("EPUB_FIXED_LAYOUT");
	});
});

describe("a fixed-layout EPUB's contents", () => {
	it("reads the nav's toc, each entry at the first page of its target, fragments and all", async () => {
		const archive = await open(
			manga({
				useEpub3Nav: true,
				spineIds: ["p1", "p2", "p3", "p2"],
				navPoints: [
					{ label: "  Opening\n  page ", href: "xhtml/p1.xhtml" },
					{ label: "Battle", href: "xhtml/p2.xhtml#panel-4" },
					{ label: "Not in the spine", href: "xhtml/missing.xhtml" },
					{ label: "Outside", href: "https://example.com/p3.xhtml" },
					{ label: "", href: "xhtml/p3.xhtml" },
				],
				navExtra:
					'<nav epub:type="page-list"><ol><li><a href="xhtml/p3.xhtml">3</a></li></ol></nav>',
			}),
		);
		expect(archive.outline).toEqual([
			{ title: "Opening page", page: 0 },
			{ title: "Battle", page: 1 },
		]);
	});

	it("falls back to the NCX when the book has no nav", async () => {
		const archive = await open(
			manga({
				navPoints: [
					{ label: "One", href: "xhtml/p1.xhtml" },
					{ label: "Three", href: "xhtml/p3.xhtml" },
				],
			}),
		);
		expect(archive.outline).toEqual([
			{ title: "One", page: 0 },
			{ title: "Three", page: 2 },
		]);
	});

	it("reads an EPUB 2 NCX that declares its DTD", async () => {
		const archive = await open(
			manga({
				ncxProlog: `\n${NCX_DOCTYPE}`,
				navPoints: [
					{ label: "One", href: "xhtml/p1.xhtml" },
					{ label: "Two", href: "xhtml/p2.xhtml" },
				],
			}),
		);
		expect(archive.outline).toEqual([
			{ title: "One", page: 0 },
			{ title: "Two", page: 1 },
		]);
	});

	it("is empty, and the book still opens, for an NCX that declares entities", async () => {
		for (const prolog of [
			'<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "x.dtd" [<!ENTITY t "Leaked">]>',
			'<!DOCTYPE ncx SYSTEM "file:///etc/passwd" [<!ENTITY t SYSTEM "file:///etc/passwd">]>',
			`${NCX_DOCTYPE}<!ENTITY t "Leaked">`,
			`${NCX_DOCTYPE}${NCX_DOCTYPE}`,
		]) {
			const archive = await open(
				manga({ ncxProlog: prolog, navPoints: [{ label: "&t;", href: "xhtml/p1.xhtml" }] }),
			);
			expect(archive.pages).toHaveLength(3);
			expect(archive.outline).toEqual([]);
		}
	});

	it("is empty, and the book still opens, when the nav cannot be read", async () => {
		const archive = await open(
			manga({
				useEpub3Nav: true,
				navExtra: '<!ENTITY x "y">',
			}),
		);
		expect(archive.pages).toHaveLength(3);
		expect(archive.outline).toEqual([]);
	});
});

describe("untrusted XML", () => {
	const parser = new DOMParser();

	it("parses a plain document and one with an html DOCTYPE", () => {
		expect(parseUntrusted("<a><b/></a>", "application/xml", parser)).not.toBeNull();
		expect(
			parseUntrusted('<?xml version="1.0"?>\n<!DOCTYPE html>\n<a/>', "application/xml", parser),
		).not.toBeNull();
	});

	it("parses an ncx or XHTML 1.1 DOCTYPE that only names its DTD", () => {
		for (const text of [
			`${NCX_DOCTYPE}\n<ncx/>`,
			'<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html/>',
			"<!DOCTYPE ncx SYSTEM 'ncx.dtd'><ncx/>",
		])
			expect(parseUntrusted(text, "application/xml", parser)).not.toBeNull();
	});

	it("refuses entity declarations, an internal subset, an external DTD on another root and malformed XML", () => {
		for (const text of [
			'<!DOCTYPE ncx [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><ncx>&b;</ncx>',
			'<!DOCTYPE ncx PUBLIC "p" "s" [<!ENTITY x SYSTEM "file:///etc/passwd">]><ncx>&x;</ncx>',
			`${NCX_DOCTYPE}<!DOCTYPE ncx [<!ENTITY x "y">]><ncx>&x;</ncx>`,
			'<!DOCTYPE ncx PUBLIC "a>b" [<!ENTITY x "y">]><ncx>&x;</ncx>',
			'<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>',
			'<!DOCTYPE html [<!ENTITY x "y">]><a/>',
			'<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>',
			'<a><!ENTITY x "y"></a>',
			"<a><b></a>",
		])
			expect(parseUntrusted(text, "application/xml", parser)).toBeNull();
	});
});

describe("resolvePath", () => {
	it("resolves against the document's folder and stays inside the archive", () => {
		expect(resolvePath("OEBPS/xhtml/p1.xhtml", "../images/a%20b.png#x")).toBe(
			"OEBPS/images/a b.png",
		);
		expect(resolvePath("OEBPS/p.xhtml", "../../x.png")).toBeNull();
		expect(resolvePath("OEBPS/p.xhtml", "/x.png")).toBeNull();
		expect(resolvePath("OEBPS/p.xhtml", "data:image/png;base64,AAAA")).toBeNull();
		expect(resolvePath("OEBPS/p.xhtml", "%E0%A4%A")).toBeNull();
	});
});
