// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { checkBookMarkup, MARKUP_LIMITS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { parseSection, SECTION_CSP, sanitizeCss, sanitizeSection } from "../convert/sanitize";
import { declaredSectionHost, type SectionHost } from "../convert/section-host";
import { epubFormatParser, isFixedLayoutPackage, readPageList } from "../parsers/epub-format";
import { BOOK_FORMAT_IMPORTER_VERSION, IMPORTER_VERSION, runImportPipeline } from "../pipeline";
import { buildEpub, type EpubFixture, LANDSCAPE_PNG_BASE64 } from "../test-fixtures/build-epub";
import type { BookPayload, PrepareImage } from "../types";
import { utf8ByteLength } from "../utils/encoding";
import { BLOB_IMAGE_LIMITS } from "../utils/image-analysis";

async function parse(fixture: EpubFixture): Promise<BookPayload> {
	const bytes = await buildEpub(fixture);
	return epubFormatParser.parse({ kind: "bytes", bytes, fileName: "test.epub" });
}

const STYLED: EpubFixture = {
	title: "Styled",
	opfDir: "OEBPS",
	files: [
		{
			href: "css/book.css",
			mediaType: "text/css",
			text: ".it { font-style: italic } .sc { font-variant: small-caps } .i1 { margin-left: 1em } .i2 { margin-left: 2em }",
		},
	],
	images: [{ href: "images/plate.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
	chapters: [
		{
			id: "c1",
			href: "text/c1.xhtml",
			title: "One",
			head: '<link rel="stylesheet" href="../css/book.css"/>',
			body:
				'<h1 id="top">Chapter One</h1><p>A <span class="it">quiet</span> word from <span class="sc">Rome</span>.</p>' +
				'<div class="poem"><p>Line one,</p><p class="i1">line two,</p><p class="i2">line three.</p></div>' +
				'<p>See <a href="c2.xhtml#later">later</a> and <a href="https://example.com/x">the site</a>.</p>',
		},
		{
			id: "c2",
			href: "text/c2.xhtml",
			title: "Two",
			head: '<link rel="stylesheet" href="../css/book.css"/>',
			body:
				'<h1>Chapter Two</h1><p>Opening.</p><p id="later">Later <span epub:type="pagebreak" id="pg9" title="9"/>here.</p>' +
				'<div><img src="../images/plate.png" alt="Plate"/></div><p>After the plate.</p>',
		},
	],
	navPoints: [
		{ label: "One", href: "text/c1.xhtml" },
		{
			label: "Two",
			href: "text/c2.xhtml",
			children: [{ label: "Later", href: "text/c2.xhtml#later" }],
		},
	],
};

describe("epubFormatParser", () => {
	it("clamps TOC depth, titles and alt text to what the codec stores, so the markup stays whole", async () => {
		type Nav = NonNullable<EpubFixture["navPoints"]>[number];
		let deep: Nav = { label: "Level 20", href: "c1.xhtml#d" };
		for (let level = 19; level >= 1; level--) {
			deep = {
				label: `Level ${level}${level === 3 ? "\ud800" : ""}`,
				href: `c1.xhtml#l${level}`,
				children: [deep],
			};
		}
		const anchors = Array.from({ length: 20 }, (_, i) => `<p id="l${i + 1}">P${i + 1}.</p>`).join(
			"",
		);
		const r = await parse({
			images: [{ href: "plate.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
			chapters: [
				{
					id: "c1",
					href: "c1.xhtml",
					body: `${anchors}<p id="d">Deep.</p><img src="plate.png" alt="${"a".repeat(2500)}"/>`,
				},
			],
			navPoints: [deep],
		});
		if (!r.markup) throw new Error("no markup");
		expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
		expect(Math.max(...r.markup.chapters.map((c) => c.level ?? 0))).toBe(
			MARKUP_LIMITS.chapterLevel,
		);
		expect(r.markup.chapters.some((c) => c.title === "Level 3\ufffd")).toBe(true);
		expect(r.markup.imageAnchors[0]?.alt).toHaveLength(MARKUP_LIMITS.imageAltChars);
	});

	it("keeps book-format versions above every legacy one", () => {
		expect(BOOK_FORMAT_IMPORTER_VERSION).toBeGreaterThan(IMPORTER_VERSION);
	});

	function flakyHost(failures: number): SectionHost & { calls: number } {
		const host = {
			calls: 0,
			load(parsed: Parameters<SectionHost["load"]>[0]) {
				host.calls++;
				if (host.calls <= failures) return Promise.reject(new Error("frame timeout"));
				return declaredSectionHost.load(parsed);
			},
		};
		return host;
	}

	async function parseWithHost(host: SectionHost): Promise<BookPayload> {
		const bytes = await buildEpub(STYLED);
		return epubFormatParser.parse({ kind: "bytes", bytes, fileName: "test.epub" }, undefined, {
			bookFormat: { createSectionHost: () => host },
		});
	}

	it("retries a section whose styling frame fails once and keeps all its text", async () => {
		const host = flakyHost(1);
		const r = await parseWithHost(host);
		expect(host.calls).toBe(3);
		expect(r.content).toContain("line three.");
		expect(r.content).toContain("After the plate.");
	});

	it("refuses the book when the styling frame fails a section twice, never mixing hosts", async () => {
		await expect(parseWithHost(flakyHost(2))).rejects.toThrow("EPUB_STYLE_FAILED");
	});

	it("carries class-only italics, small caps and verse indents in the markup", async () => {
		const r = await parse(STYLED);
		const markup = r.markup;
		if (!markup) throw new Error("no markup");
		expect(checkBookMarkup(markup, r.content).ok).toBe(true);
		const slice = (type: string) =>
			markup.marks.filter((m) => m.type === type).map((m) => r.content.slice(m.start, m.end));
		expect(slice("em")).toEqual(["quiet"]);
		expect(slice("smallCaps")).toEqual(["Rome"]);
		const verse = markup.blocks.find((b) => b.kind === "verseGroup");
		expect(
			verse?.kind === "verseGroup" &&
				(verse.children ?? []).map((c) => (c.kind === "verseLine" ? (c.indent ?? 0) : -1)),
		).toEqual([0, 1, 2]);
	});

	it("keeps headings out of band and the text free of # lines", async () => {
		const r = await parse(STYLED);
		expect(r.content).not.toMatch(/^#/m);
		expect(r.content.startsWith("Chapter One\n\nA quiet word from Rome.")).toBe(true);
		expect(r.markup?.headings.map((h) => r.content.slice(h.start, h.end))).toEqual([
			"Chapter One",
			"Chapter Two",
		]);
		expect(r.fileFormat).toBe("epub");
		expect(r.original?.extension).toBe("epub");
	});

	it("places chapters from the TOC, fragments included, and fills the legacy columns", async () => {
		const r = await parse(STYLED);
		const chapters = r.markup?.chapters ?? [];
		expect(chapters.map((c) => [c.title, r.content.slice(c.start, c.start + 8)])).toEqual([
			["One", "Chapter "],
			["Two", "Chapter "],
			["Later", "Later he"],
		]);
		expect(chapters[2].level).toBe(1);
		expect(r.chapters?.map((c) => c.startByte)).toEqual(
			chapters.map((c) => utf8ByteLength(r.content.slice(0, c.start))),
		);
		expect(r.linkRanges).toEqual([expect.objectContaining({ href: "https://example.com/x" })]);
	});

	it("lists a chapter nested under a part page that holds only an image, at the same start", async () => {
		const r = await parse({
			title: "Parts",
			images: [{ href: "images/part.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
			chapters: [
				{
					id: "p1",
					href: "text/p1.xhtml",
					title: "Part I",
					body: '<div><img src="../images/part.png" alt=""/></div>',
				},
				{ id: "c1", href: "text/c1.xhtml", title: "Chapter 1", body: "<p>First words.</p>" },
				{ id: "c2", href: "text/c2.xhtml", title: "Chapter 2", body: "<p>Second words.</p>" },
			],
			navPoints: [
				{
					label: "Part I",
					href: "text/p1.xhtml",
					children: [
						{ label: "Chapter 1", href: "text/c1.xhtml" },
						{ label: "Chapter 2", href: "text/c2.xhtml" },
					],
				},
				{ label: "Chapter 2", href: "text/c2.xhtml" },
			],
		});
		const chapters = r.markup?.chapters ?? [];
		expect(
			chapters.map((c) => [c.title, r.content.slice(c.start).trimStart().slice(0, 6)]),
		).toEqual([
			["Part I", "First "],
			["Chapter 1", "First "],
			["Chapter 2", "Second"],
		]);
		expect(chapters[0].start).toBe(chapters[1].start);
	});

	it("resolves internal links, page breaks and images across sections", async () => {
		const r = await parse(STYLED);
		const markup = r.markup;
		if (!markup) throw new Error("no markup");
		const internal = markup.marks.find((m) => m.type === "internalLink");
		expect(internal && r.content.slice(internal.start, internal.end)).toBe("later");
		expect(
			internal?.type === "internalLink" && r.content.slice(internal.target, internal.target + 5),
		).toBe("Later");
		expect(markup.pageBreaks.map((p) => p.label)).toEqual(["9"]);
		expect(markup.imageAnchors).toHaveLength(1);
		expect(r.content.slice(markup.imageAnchors[0].at).startsWith("After the plate.")).toBe(true);
		expect(r.images).toHaveLength(1);
		expect(r.imageAnchors?.[0]).toMatchObject({ key: markup.imageAnchors[0].image, alt: "Plate" });
	});

	it("links a printed contents page to its chapters, by file and by fragment (LESE-238)", async () => {
		const r = await parse({
			title: "Printed contents",
			opfDir: "OEBPS",
			chapters: [
				{
					id: "toc",
					href: "text/toc.xhtml",
					title: "Contents",
					body:
						'<h1>Contents</h1><p><a href="c1.xhtml">Chapter 1: Dawn</a></p>' +
						'<p><a href="../text/part.xhtml#ch2">Chapter 2: Dusk</a></p>',
				},
				{ id: "c1", href: "text/c1.xhtml", title: "Dawn", body: "<h1>Dawn</h1><p>Morning.</p>" },
				{
					id: "part",
					href: "text/part.xhtml",
					title: "Part",
					body: '<p>Interlude.</p><h1 id="ch2">Dusk</h1><p>Evening.</p>',
				},
			],
			navPoints: [{ label: "Dawn", href: "text/c1.xhtml" }],
		});
		const links = (r.markup?.marks ?? []).filter((m) => m.type === "internalLink");
		const targets = links.map((m) => [
			r.content.slice(m.start, m.end),
			m.type === "internalLink" && r.content.slice(m.target, m.target + 4),
		]);
		expect(targets).toEqual([
			["Chapter 1: Dawn", "Dawn"],
			["Chapter 2: Dusk", "Dusk"],
		]);
	});

	const FIGURE: EpubFixture = {
		title: "Figure",
		images: [{ href: "images/plate.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				body: '<p>Before.</p><figure><img src="images/plate.png" alt="The plate"/><figcaption>A plate.</figcaption></figure><p>After.</p>',
			},
		],
	};

	const figureOf = (r: BookPayload) => {
		const figure = r.markup?.blocks.find((b) => b.kind === "figure");
		if (figure?.kind !== "figure") throw new Error("no figure block");
		return figure;
	};

	it("gives a figure its image's intrinsic size, so the reader reserves the box before decode", async () => {
		const r = await parse(FIGURE);
		expect(figureOf(r)).toMatchObject({ width: 1200, height: 100 });
		expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
	});

	it("prepares images under the blob store limits and keeps an image still over them as alt text in its box", async () => {
		const seen: unknown[] = [];
		const overLimit: PrepareImage = async (blob, size, limits) => {
			seen.push(limits);
			return {
				blob,
				width: size?.width ?? 0,
				height: size?.height ?? 0,
				isLineArt: false,
				overLimit: true,
			};
		};
		const bytes = await buildEpub(FIGURE);
		const r = await epubFormatParser.parse(
			{ kind: "bytes", bytes, fileName: "f.epub" },
			undefined,
			{
				prepareImage: overLimit,
			},
		);
		expect(seen).toEqual([BLOB_IMAGE_LIMITS]);
		expect(r.images).toBeNull();
		expect(r.markup?.imageAnchors).toEqual([expect.objectContaining({ alt: "The plate" })]);
		expect(r.importReport?.imagesDropped).toBe(1);
		expect(figureOf(r)).toMatchObject({ width: 1200, height: 100 });
	});

	it("turns an NCX page list into page breaks, roman labels kept", async () => {
		const r = await parse({
			...STYLED,
			ncxExtra:
				'<pageList><pageTarget type="front" value="1"><navLabel><text>ix</text></navLabel><content src="text/c1.xhtml#top"/></pageTarget>' +
				'<pageTarget type="normal" value="9"><navLabel><text>9</text></navLabel><content src="text/c2.xhtml#later"/></pageTarget></pageList>',
		});
		expect(r.markup?.pageBreaks.map((p) => p.label)).toEqual(["ix", "9"]);
	});

	it("reads an EPUB 3 page-list nav", () => {
		const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav>
<nav epub:type="page-list"><ol><li><a href="c1.xhtml#p1">i</a></li><li><a href="c2.xhtml#p2"> 2 </a></li></ol></nav></body></html>`;
		expect(readPageList(nav, new DOMParser())).toEqual([
			{ href: "c1.xhtml#p1", page: "i" },
			{ href: "c2.xhtml#p2", page: "2" },
		]);
	});

	it("drops the book's scripts and remote references and keeps its text", async () => {
		const r = await parse({
			chapters: [
				{
					id: "c1",
					href: "c1.xhtml",
					head: '<script>window.__ran = true</script><link rel="stylesheet" href="https://canary.invalid/x.css"/>',
					body: '<p onclick="window.__ran = true">Safe <img src="https://canary.invalid/i.png" alt="remote"/>text.</p><script>window.__ran = true</script>',
				},
			],
		});
		expect(r.content).toBe("Safe text.");
		expect(r.images).toBeNull();
		expect(r.markup?.imageAnchors).toEqual([]);
	});
});

describe("encrypted EPUBs", () => {
	const chapter = { id: "c1", href: "c1.xhtml", body: "<p>Words.</p>" };
	const encryption = (...algorithms: string[]) =>
		`<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">${algorithms
			.map(
				(a, i) =>
					`<enc:EncryptedData><enc:EncryptionMethod Algorithm="${a}"/><enc:CipherData><enc:CipherReference URI="OEBPS/f${i}"/></enc:CipherData></enc:EncryptedData>`,
			)
			.join("")}</encryption>`;
	const withEncryption = (xml: string) =>
		parse({ chapters: [chapter], rootFiles: [{ path: "META-INF/encryption.xml", text: xml }] });

	it("refuses a book whose text is encrypted with IMPORT_DRM", async () => {
		const aes = "http://www.w3.org/2001/04/xmlenc#aes128-cbc";
		await expect(withEncryption(encryption(aes))).rejects.toThrow("IMPORT_DRM");
		await expect(
			withEncryption(encryption("http://www.idpf.org/2008/embedding", aes)),
		).rejects.toThrow("IMPORT_DRM");
	});

	it("imports a book whose fonts alone are obfuscated", async () => {
		const r = await withEncryption(
			encryption("http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"),
		);
		expect(r.content).toContain("Words.");
	});
});

describe("fixed-layout EPUBs", () => {
	const chapter = { id: "c1", href: "c1.xhtml", body: "<p>Panel.</p>" };

	it("refuses a pre-paginated package with a page it cannot read with EPUB_FIXED_LAYOUT", async () => {
		await expect(
			parse({
				chapters: [{ ...chapter, body: '<img src="none.png" alt=""/>' }],
				extraMetadata: '<meta property="rendition:layout">pre-paginated</meta>',
			}),
		).rejects.toThrow("EPUB_FIXED_LAYOUT");
	});

	it("refuses when every itemref is pre-paginated, and Kindle and Apple flags", () => {
		const opf = (meta: string, props = "") =>
			`<package><metadata>${meta}</metadata><spine><itemref idref="a"${props}/><itemref idref="b"${props}/></spine></package>`;
		expect(
			isFixedLayoutPackage(opf("", ' properties="rendition:layout-pre-paginated"'), null),
		).toBe(true);
		expect(isFixedLayoutPackage(opf('<meta name="fixed-layout" content="true"/>'), null)).toBe(
			true,
		);
		expect(
			isFixedLayoutPackage(
				opf(""),
				'<display_options><platform name="*"><option name="fixed-layout">true</option></platform></display_options>',
			),
		).toBe(true);
	});

	it("accepts reflowable books and books with only some fixed pages", () => {
		const mixed =
			'<package><metadata></metadata><spine><itemref idref="a" properties="rendition:layout-pre-paginated"/><itemref idref="b"/></spine></package>';
		expect(isFixedLayoutPackage(mixed, null)).toBe(false);
		expect(
			isFixedLayoutPackage(
				'<package><metadata><meta property="rendition:layout">pre-paginated</meta></metadata><spine><itemref idref="a" properties="rendition:layout-reflowable"/></spine></package>',
				null,
			),
		).toBe(false);
	});

	it("leaves the legacy importer untouched by the check", async () => {
		const bytes = await buildEpub({ chapters: [chapter] });
		const payload = await runImportPipeline({ kind: "bytes", bytes, fileName: "a.epub" });
		expect(payload.markup).toBeUndefined();
		const withFormat = await runImportPipeline(
			{ kind: "bytes", bytes, fileName: "a.epub" },
			{ bookFormat: {} },
		);
		expect(withFormat.content).toBe("Panel.");
		expect(withFormat.markup?.blocks).toHaveLength(1);
	});
});

describe("sanitizeSection", () => {
	async function sanitized(html: string, files: Record<string, string> = {}) {
		const parsed = parseSection(
			`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:svg="http://www.w3.org/2000/svg"><head><title>t</title>${html}</body></html>`.replace(
				"</head>",
				"",
			),
			new DOMParser(),
		);
		await sanitizeSection(parsed, "/OEBPS/text/c.xhtml", async (p) => files[p] ?? null);
		return parsed.doc;
	}

	it("drops a script link whose scheme hides behind a tab or a newline", async () => {
		const doc = await sanitized(
			'</head><body><p><a href="java&#9;script:alert(1)">a</a><a href=" j&#10;avascript:x">b</a><a href="#n1">c</a></p>',
		);
		const hrefs = Array.from(doc.getElementsByTagName("a")).map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual([null, null, "#n1"]);
	});

	it("removes scripts, handlers, remote stylesheets, base and refresh", async () => {
		const doc = await sanitized(
			'<base href="https://canary.invalid/"/><meta http-equiv="refresh" content="0;url=https://canary.invalid/"/>' +
				'<link rel="stylesheet" href="https://canary.invalid/a.css"/><script>1</script></head>' +
				'<body onload="x()"><p onclick="x()">t</p><iframe src="https://canary.invalid/f"><p>inside</p></iframe><object data="https://canary.invalid/o">fallback</object>',
		);
		const html = new XMLSerializer().serializeToString(doc);
		expect(html).not.toContain("canary.invalid");
		expect(html).not.toMatch(/<script|onload|onclick|<iframe|<object|<base/);
		expect(html).toContain("inside");
		expect(html).toContain("fallback");
		const csp = Array.from(doc.getElementsByTagName("meta")).map((m) => m.getAttribute("content"));
		expect(csp).toEqual([SECTION_CSP]);
	});

	it("moves image sources out of reach and strips URL attributes", async () => {
		const doc = await sanitized(
			'</head><body><img src="../images/a.png" srcset="https://canary.invalid/b.png 2x" alt="a"/>' +
				'<svg:svg><svg:image href="https://canary.invalid/s.png"/><svg:rect fill="url(https://canary.invalid/f)"/></svg:svg>' +
				'<video poster="https://canary.invalid/p.png"><source src="https://canary.invalid/v.mp4"/>video text</video>',
		);
		const img = doc.getElementsByTagName("img")[0];
		expect(img.getAttribute("src")).toBeNull();
		expect(img.getAttribute("srcset")).toBeNull();
		expect(img.getAttribute("data-lf-src")).toBe("../images/a.png");
		const html = new XMLSerializer().serializeToString(doc);
		expect(html.replace(/data-lf-src="[^"]*"/g, "")).not.toContain("canary.invalid");
		expect(html).toContain("video text");
	});

	it("inlines archive stylesheets without anything that can fetch", async () => {
		const doc = await sanitized(
			'<link rel="stylesheet" href="../css/a.css"/></head><body><p>t</p>',
			{
				"/OEBPS/css/a.css":
					"@import url(https://canary.invalid/i.css); @import 'b.css'; @font-face { src: url(../fonts/f.otf) } p { background: u\\72l(https://canary.invalid/x.png) }",
				"/OEBPS/css/b.css":
					".it { font-style: italic; background-image: image-set('https://canary.invalid/y.png' 1x) }",
			},
		);
		const css = Array.from(doc.getElementsByTagName("style"))
			.map((s) => s.textContent)
			.join("\n");
		expect(css).toContain(".it { font-style: italic");
		expect(css).not.toMatch(/canary\.invalid|url\(|@import|image-set/i);
	});

	it("leaves no escape that a browser could decode into url()", () => {
		const css = sanitizeCss(
			"a { background: u\\5c 72l(https://canary.invalid/x) } b { background: u\\\\72l(y) }",
		);
		expect(css).not.toMatch(/url\(|\\/);
	});

	it("keeps escaped delimiters escaped, so a string or block never ends early", () => {
		const css =
			'.a::after { content: "\\A" } .b::before { content: "\\"" } .c { x: \\7D } .it { font-style: italic }';
		expect(sanitizeCss(css)).toBe(css);
		expect(sanitizeCss("p { background: u\\72l\\28 https://canary.invalid/x) }")).not.toMatch(
			/url\(/,
		);
	});

	it("never lets inlined CSS close its style element", () => {
		expect(sanitizeCss('p::after { content: "</style><p>injected" }')).not.toContain("</style");
	});

	it("keeps @namespace without a url()", () => {
		expect(sanitizeCss('@namespace epub url("http://www.idpf.org/2007/ops"); a{}')).toBe(
			'@namespace epub "http://www.idpf.org/2007/ops"; a{}',
		);
	});

	it("neutralises an image-set it cannot match whole", () => {
		const css = sanitizeCss(
			"p { background-image: image-set('https://canary.invalid/x.png' 1x, linear-gradient(rgb(0,0,0),red) 2x) } q { background: -webkit-image-set(url(a) 1x) }",
		);
		expect(css).not.toMatch(/image-set\(|url\(/i);
	});

	it("stays linear on hostile CSS without a closing paren or comment end", async () => {
		const spaces = " ".repeat(30_000);
		const hostile = [
			`@namespace url(${spaces}`,
			`@import url(${spaces}`,
			`@namespace x url('${spaces}`,
			"/*".repeat(20_000),
			"url(".repeat(20_000),
		];
		for (const css of hostile) {
			const started = performance.now();
			sanitizeCss(css);
			await sanitized(`<style>${css.replace(/</g, "")}</style></head><body><p>t</p>`);
			expect(performance.now() - started).toBeLessThan(500);
		}
	});

	it("puts the CSP in a real XHTML head when the section root is not XHTML", async () => {
		const parsed = parseSection(
			'<html lang="en"><head><title>t</title></head><body xmlns:h="http://www.w3.org/1999/xhtml" class="b"><h:div style="color: red">Kept text.</h:div></body></html>',
			new DOMParser(),
		);
		await sanitizeSection(parsed, "/OEBPS/c.xhtml", async () => null);
		const { doc } = parsed;
		const root = doc.documentElement;
		expect(root.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
		expect(root.getAttribute("lang")).toBe("en");
		const [head, body] = Array.from(root.children);
		expect(head.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
		expect(head.firstElementChild?.getAttribute("content")).toBe(SECTION_CSP);
		expect(body.localName).toBe("body");
		expect(body.getAttribute("class")).toBe("b");
		expect(body.textContent).toBe("Kept text.");
	});

	it("removes templates and inlines a sheet linked twice once", async () => {
		const doc = await sanitized(
			'<link rel="stylesheet" href="a.css"/><link rel="stylesheet" href="./a.css"/></head>' +
				'<body><template shadowrootmode="open"><img src="https://canary.invalid/t.png"/></template><p>t</p>',
			{ "/OEBPS/text/a.css": ".it { font-style: italic }" },
		);
		expect(doc.getElementsByTagName("template")).toHaveLength(0);
		expect(doc.getElementsByTagName("style")).toHaveLength(1);
	});

	it("never protects a @namespace string that a newline ends", () => {
		const css = sanitizeCss(
			'@namespace \'a\n;@import"https://canary.invalid/hab.css";\n\'; @namespace "b\n;p{background:url(https://canary.invalid/x.png)}\n";',
		);
		expect(css).not.toMatch(/canary\.invalid|@import|url\(/i);
	});

	it("inlines an @import written without a space", async () => {
		const doc = await sanitized('<style>@import"b.css";</style></head><body><p>t</p>', {
			"/OEBPS/text/b.css": ".it { font-style: italic }",
		});
		expect(doc.getElementsByTagName("style")[0]?.textContent).toContain(
			".it { font-style: italic }",
		);
	});

	it("moves the head before the body, so its CSP covers every style", async () => {
		const parsed = parseSection(
			'<html xmlns="http://www.w3.org/1999/xhtml"><body><style>p{}</style><p>t</p></body><head><title>t</title></head></html>',
			new DOMParser(),
		);
		await sanitizeSection(parsed, "/OEBPS/c.xhtml", async () => null);
		const first = parsed.doc.documentElement.firstElementChild;
		expect(first?.localName).toBe("head");
		expect(first?.firstElementChild?.getAttribute("content")).toBe(SECTION_CSP);
	});

	it("stops reading imported sheets once the section's CSS budget is spent", async () => {
		const big = `p{color:red}${" ".repeat(1_500_000)}`;
		const files: Record<string, string> = {
			"/OEBPS/text/a.css": Array.from({ length: 10 }, (_, i) => `@import "s${i}.css";`).join(""),
		};
		for (let i = 0; i < 10; i++) files[`/OEBPS/text/s${i}.css`] = big;
		const reads: string[] = [];
		const parsed = parseSection(
			'<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="a.css"/></head><body><p>t</p></body></html>',
			new DOMParser(),
		);
		await sanitizeSection(parsed, "/OEBPS/text/c.xhtml", async (p) => {
			reads.push(p);
			return files[p] ?? null;
		});
		expect(reads.length).toBeLessThan(6);
	});

	it("reads @namespace only where a browser does, never out of a string", () => {
		const vectors = [
			'p{font-family:"@namespace "; background-image:url(https://canary.invalid/x.png); quotes:"x"}',
			'@x "@namespace "; @\\69mport url(https://canary.invalid/esc.css); @y "";',
			'@namespace a "x"; p{} @namespace b url(https://canary.invalid/late.css);',
		];
		for (const css of vectors)
			expect(sanitizeCss(css)).not.toMatch(/canary\.invalid|url\(|@import/i);
		expect(sanitizeCss('@namespace x "a<b"; p{}')).toBe(" p{}");
		const joined = sanitizeCss("p{background:u/@import;*ns9*/rl(https://canary.invalid/join.png)}");
		expect(joined.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/url\(/i);
		expect(joined).not.toContain("/*");
	});

	it("neutralises an escaped url() in an SVG presentation attribute", async () => {
		const doc = await sanitized(
			'</head><body><svg xmlns="http://www.w3.org/2000/svg"><rect mask="u\\72l(https://canary.invalid/m.svg#m)" fill="image-s\\65t(\'https://canary.invalid/f.png\' 1x)"/></svg><p>t</p>',
		);
		const rect = doc.getElementsByTagName("rect")[0];
		expect(rect.getAttribute("mask")).not.toMatch(/canary\.invalid/);
		expect(rect.getAttribute("fill")).not.toMatch(/canary\.invalid/);
		const crlf = await sanitized(
			'</head><body><svg xmlns="http://www.w3.org/2000/svg"><rect mask="\\75&#13;&#10;rl(https://canary.invalid/m.png)"/></svg><p>t</p>',
		);
		expect(crlf.getElementsByTagName("rect")[0].getAttribute("mask")).not.toMatch(
			/canary\.invalid/,
		);
	});
});
