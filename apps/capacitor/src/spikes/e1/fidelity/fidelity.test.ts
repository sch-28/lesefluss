import JSZip from "jszip";
import { beforeAll, describe, expect, it } from "vitest";
import { BOLD, extractCanonical, ITALIC, MONO, SMALL_CAPS, type StyleView, SUP } from "./canonical";
import { FixedLayoutError, isFixedLayout, openEpub, resolvePath, sanitizeCss } from "./epub-source";
import { align, comparable, coverageOf, stylePreservation, symbolCoverage } from "./metrics";
import { renderCanonical } from "./render";

const BLOCKS = new Set([
	"body",
	"p",
	"div",
	"h1",
	"h2",
	"blockquote",
	"table",
	"tr",
	"section",
	"pre",
	"ul",
]);

/** A stand-in for getComputedStyle that knows tags and a few classes, like a publisher's stylesheet would. */
function fakeStyle(el: Element): StyleView {
	const tag = el.localName;
	const cls = el.getAttribute("class") ?? "";
	const inline = (el as HTMLElement).style;
	return {
		display: BLOCKS.has(tag)
			? "block"
			: tag === "td"
				? "table-cell"
				: tag === "li"
					? "list-item"
					: "inline",
		whiteSpace: el.closest("pre") ? "pre" : "normal",
		fontStyle: tag === "em" || tag === "i" || cls.includes("CharOverride-1") ? "italic" : "normal",
		fontWeight: tag === "b" || tag === "strong" || /^h\d$/.test(tag) ? "700" : "400",
		fontVariantCaps: cls.includes("sc") ? "small-caps" : "normal",
		fontVariant: "normal",
		verticalAlign: tag === "sup" ? "super" : tag === "sub" ? "sub" : "baseline",
		fontFamily: el.closest("pre, code") ? "monospace" : inline?.fontFamily || "Georgia",
	} as StyleView;
}

const body = (html: string) => {
	const doc = document.implementation.createHTMLDocument("t");
	doc.body.innerHTML = html;
	return doc.body;
};

/** Flags inherit down the tree; a fake that only looks at the element itself must cascade by hand. */
const cascading = (el: Element): StyleView => {
	const own = fakeStyle(el);
	let p = el.parentElement;
	while (p) {
		const s = fakeStyle(p);
		if (own.fontStyle === "normal") own.fontStyle = s.fontStyle;
		if (own.fontWeight === "400") own.fontWeight = s.fontWeight;
		if (own.fontVariantCaps === "normal") own.fontVariantCaps = s.fontVariantCaps;
		p = p.parentElement;
	}
	return own;
};

describe("extractCanonical", () => {
	it("separates blocks, keeps headings and line breaks", () => {
		const c = extractCanonical(
			body("<h1>Title</h1><p>One  two\nthree</p><p>a<br>b</p>"),
			cascading,
		);
		expect(c.text).toBe("Title\n\nOne two three\n\na\nb");
		expect(c.headings).toEqual([{ char: 0, level: 1 }]);
		expect(c.ref.chars).toBe("TitleOnetwothreeab");
	});

	it("records style runs from computed styles, class-based italics included", () => {
		const c = extractCanonical(
			body(
				'<p>plain <em>it</em> <span class="CharOverride-1">ov</span> <b>bo</b> <span class="sc">caps</span>x<sup>1</sup></p>',
			),
			cascading,
		);
		const at = (s: string) => {
			const i = c.text.indexOf(s);
			const flags = c.runs.filter((r) => r.start <= i && i + s.length <= r.end).map((r) => r.flags);
			return flags.length === 1 ? flags[0] : undefined;
		};
		expect(at("it")).toBe(ITALIC);
		expect(at("ov")).toBe(ITALIC);
		expect(at("bo")).toBe(BOLD);
		expect(at("caps")).toBe(SMALL_CAPS);
		expect(at("1")).toBe(SUP);
		expect(at("plain")).toBeUndefined();
		expect(c.runs.every((r) => r.end > r.start)).toBe(true);
	});

	it("keeps every non-whitespace character, table cells and hidden text included", () => {
		const c = extractCanonical(
			body(
				'<table><tr><td>A1</td><td>B1</td></tr></table><p style="display:none">hid</p><script>x()</script>',
			),
			cascading,
		);
		expect(c.text).toBe("A1 B1\n\nhid");
		expect(c.ref.chars).toBe("A1B1hid");
	});

	it("anchors an image to the block after it, or to the end", () => {
		const c = extractCanonical(
			body('<p>a</p><img src="x.png" alt="X"><p>b</p><img src="y.png">'),
			cascading,
		);
		expect(c.images.map((i) => [i.char, i.src, i.alt])).toEqual([
			[3, "x.png", "X"],
			[c.text.length, "y.png", ""],
		]);
	});
});

describe("extractCanonical edge cases", () => {
	it("keeps adjacent inlines joined", () => {
		expect(extractCanonical(body("<p>a<em>b</em>c</p>"), cascading).text).toBe("abc");
	});

	it("marks note references in both nesting orders as superscript, not their siblings", () => {
		const c = extractCanonical(
			body('<p>word<sup><a href="#n1">1</a></sup> next<a href="#n2"><sup>2</sup></a> end</p>'),
			cascading,
		);
		expect(c.text).toBe("word1 next2 end");
		const flagAt = (i: number) => c.runs.find((r) => r.start <= i && i < r.end)?.flags ?? 0;
		expect(flagAt(c.text.indexOf("1"))).toBe(SUP);
		expect(flagAt(c.text.indexOf("2"))).toBe(SUP);
		expect(flagAt(c.text.indexOf("next"))).toBe(0);
	});

	it("keeps pre lines and blank lines, marked monospace", () => {
		const c = extractCanonical(
			body("<pre><code>let a = 1;\n\nb()</code></pre><p>after</p>"),
			cascading,
		);
		expect(c.text).toBe("let a = 1;\nb()\n\nafter");
		const flagAt = (i: number) => c.runs.find((r) => r.start <= i && i < r.end)?.flags ?? 0;
		for (let i = 0; i < 14; i++) if (c.text[i] !== "\n") expect(flagAt(i)).toBe(MONO);
		expect(flagAt(c.text.indexOf("after"))).toBe(0);
	});

	it("keeps a space that ends a pre text node before an inline", () => {
		const c = extractCanonical(body("<pre>said <i>no</i> twice</pre>"), cascading);
		expect(c.text).toBe("said no twice");
	});

	it("starts a heading at its first text, after a leading image", () => {
		const c = extractCanonical(body('<h2><img src="x.png"/>Title</h2><p>body</p>'), cascading);
		expect(c.text).toBe("Title\n\nbody");
		expect(c.headings).toEqual([{ char: 0, level: 2 }]);
		expect(c.images[0].char).toBe(0);
	});

	it("keeps a literal # line in a code block as text, not a heading", () => {
		const src = extractCanonical(body("<pre># install\nmake</pre><h3>Next</h3>"), cascading);
		expect(src.text).toBe("# install\nmake\n\nNext");
		expect(src.headings).toEqual([{ char: src.text.indexOf("Next"), level: 3 }]);
		const doc = document.implementation.createHTMLDocument("r");
		const article = renderCanonical(doc, src);
		expect(article.querySelectorAll("h1, h2, h3")).toHaveLength(1);
		expect(article.textContent).toContain("# install");
	});

	it("separates list items", () => {
		expect(extractCanonical(body("<ul><li>one</li><li>two</li></ul>"), cascading).text).toBe(
			"one\n\ntwo",
		);
	});

	it("keeps astral characters with one flag each", () => {
		const c = extractCanonical(body("<p>\u{1F600}<em>x</em></p>"), cascading);
		expect(c.ref.chars).toBe("\u{1F600}x");
		expect(Array.from(c.ref.flags)).toEqual([0, ITALIC]);
	});
});

describe("renderCanonical", () => {
	it("round-trips its own output through extraction", () => {
		const src = extractCanonical(
			body("<h2>Head</h2><p>a <em>b c</em> d<br>e <b>f</b><sup>2</sup></p><p>g</p>"),
			cascading,
		);
		const doc = document.implementation.createHTMLDocument("r");
		doc.body.append(renderCanonical(doc, src));
		const inlineStyle = (el: Element): StyleView => {
			const cs = cascading(el);
			const own = (el as HTMLElement).style;
			let p: Element | null = el;
			while (p) {
				const st = (p as HTMLElement).style;
				if (st?.fontStyle === "italic") cs.fontStyle = "italic";
				if (st?.fontWeight === "700") cs.fontWeight = "700";
				p = p.parentElement;
			}
			if (own?.verticalAlign) cs.verticalAlign = own.verticalAlign;
			return cs;
		};
		const back = extractCanonical(doc.body, inlineStyle);
		expect(back.text).toBe(src.text);
		expect(back.headings).toEqual(src.headings);
		expect(back.runs).toEqual(src.runs);
	});

	it("round-trips text and styles", () => {
		const src = extractCanonical(
			body("<h2>Head</h2><p>a <em>b c</em> d<br>e</p><p><b>f</b></p>"),
			cascading,
		);
		const doc = document.implementation.createHTMLDocument("r");
		const article = renderCanonical(doc, src);
		doc.body.append(article);
		expect(article.querySelector("h2")?.textContent).toBe("Head");
		expect(article.querySelectorAll("p")).toHaveLength(2);
		expect(article.querySelector("br")).not.toBeNull();
		const italic = Array.from(article.querySelectorAll("span")).find(
			(s) => s.style.fontStyle === "italic",
		);
		expect(italic?.textContent).toBe("b c");
	});
});

describe("align", () => {
	it("maps an identical output one to one", () => {
		const a = align("abcdef", "abcdef");
		expect(a.lost).toBe(0);
		expect(Array.from(a.map)).toEqual([0, 1, 2, 3, 4, 5]);
	});

	it("counts a dropped stretch and resyncs after it", () => {
		const ref = "The quick brown fox LOSTLOST jumps over the lazy dog";
		const a = align(comparable(ref), comparable(ref.replace("LOSTLOST ", "")), 6);
		expect(a.lost).toBe(8);
		expect(a.samples[0]).toContain("LOSTLOST");
	});

	it("skips inserted output", () => {
		expect(align("abcdefghijklmnop", "abcdXXXXefghijklmnop", 4).lost).toBe(0);
	});
});

describe("comparable", () => {
	it("drops whitespace and invisible characters", () => {
		expect(comparable("a\u00adb c\u200b\nd\ufeff")).toBe("abcd");
	});
});

describe("stylePreservation", () => {
	it("counts kept, lost and added flags", () => {
		const ref = Uint8Array.from([ITALIC, ITALIC, BOLD, 0]);
		const out = Uint8Array.from([ITALIC, 0, ITALIC]);
		const s = stylePreservation(ref, out, Int32Array.from([0, 1, -1, 2]));
		expect(s.italic).toEqual({ ref: 2, kept: 1 });
		expect(s.bold).toEqual({ ref: 1, kept: 0 });
		expect(s.total).toEqual({ ref: 3, kept: 1 });
		expect(s.added).toBe(1);
	});
});

describe("symbolCoverage", () => {
	it("reports a standalone symbol as dropped or kept, never silently", () => {
		const c = symbolCoverage("Preis 5 \u20ac \u2192 ende");
		expect(c.counted).toBe(12);
		expect(
			c.kept +
				Object.values(c.dropped).reduce((a, b) => a + b, 0) +
				Object.values(c.folded).reduce((a, b) => a + b, 0),
		).toBe(12);
	});

	it("keeps symbols and accents tokenizer v2 sees today", () => {
		const c = symbolCoverage("Preis 5 \u20ac \u2192 ende \ufb01ne x\u00b2 a|b \u00b0C");
		expect(c.kept).toBe(c.counted);
	});

	it("classifies characters a token skips, folds or never covers", () => {
		const c = coverageOf("ab\u20ac cd \u2192", [
			{ char: 0, word: "ab" },
			{ char: 4, word: "xd" },
		]);
		expect(c.counted).toBe(6);
		expect(c.kept).toBe(3);
		expect(c.folded).toEqual({ "U+0063 c": 1 });
		expect(Object.keys(c.dropped).map((k) => k.slice(0, 6))).toEqual(["U+20AC", "U+2192"]);
	});

	it("keeps letters after punctuation the tokenizer folded", () => {
		const c = coverageOf("don\u2019t", [{ char: 0, word: "don't" }]);
		expect(c.kept).toBe(4);
		expect(c.folded).toEqual({});
	});

	it("counts letters inside words as kept", () => {
		const c = symbolCoverage("Hello world 42");
		expect(c.counted).toBe(12);
		expect(c.kept).toBe(12);
		expect(c.dropped).toEqual({});
	});
});

describe("epub-source helpers", () => {
	it("resolves relative paths and refuses schemes", () => {
		expect(resolvePath("OEBPS/text/ch1.xhtml", "../images/a%20b.png#x")).toBe(
			"OEBPS/images/a b.png",
		);
		expect(resolvePath("OEBPS/content.opf", "/root.css")).toBe("root.css");
		expect(resolvePath("OEBPS/ch.xhtml", "https://evil.invalid/x.png")).toBe("");
		expect(resolvePath("ch.xhtml", "../../../etc/passwd")).toBe("etc/passwd");
	});

	it("neutralises remote urls and @import in CSS", () => {
		const css = sanitizeCss(
			"@import url(\"http://x/y.css\"); p { background: url(http://x/t.png) } i { src: url('f.woff') }",
			(u) => (u === "f.woff" ? "blob:f" : null),
		);
		expect(css).not.toContain("@import");
		expect(css).not.toContain("http://");
		expect(css).toContain('url("blob:f")');
	});

	it("detects pre-paginated packages", () => {
		const parse = (s: string) => new DOMParser().parseFromString(s, "application/xml");
		const fixed = parse(
			'<package xmlns="http://www.idpf.org/2007/opf"><metadata><meta property="rendition:layout">pre-paginated</meta></metadata></package>',
		);
		const reflow = parse('<package xmlns="http://www.idpf.org/2007/opf"><metadata/></package>');
		const epub2 = parse(
			'<package xmlns="http://www.idpf.org/2007/opf"><metadata><meta name="rendition:layout" content="pre-paginated"/></metadata></package>',
		);
		expect(isFixedLayout(fixed)).toBe(true);
		expect(isFixedLayout(epub2)).toBe(true);
		expect(isFixedLayout(reflow)).toBe(false);
		const perItem = parse(
			'<package xmlns="http://www.idpf.org/2007/opf"><metadata/><spine><itemref idref="a" properties="rendition:layout-pre-paginated"/><itemref idref="b" properties="page-spread-left rendition:layout-pre-paginated"/></spine></package>',
		);
		const mixed = parse(
			'<package xmlns="http://www.idpf.org/2007/opf"><metadata/><spine><itemref idref="a" properties="rendition:layout-pre-paginated"/><itemref idref="b"/></spine></package>',
		);
		expect(isFixedLayout(perItem)).toBe(true);
		expect(isFixedLayout(mixed)).toBe(false);
		expect(
			isFixedLayout(
				reflow,
				'<display_options><platform name="*"><option name="fixed-layout">true</option></platform></display_options>',
			),
		).toBe(true);
	});
});

async function epub(opfMeta: string, chapter: string, css = "") {
	const zip = new JSZip();
	zip.file(
		"META-INF/container.xml",
		'<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
	);
	zip.file(
		"OEBPS/content.opf",
		`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata>${opfMeta}</metadata><manifest><item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/><item id="css" href="style.css" media-type="text/css"/><item id="img" href="img/a.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/></spine></package>`,
	);
	zip.file("OEBPS/text/c1.xhtml", chapter);
	zip.file("OEBPS/style.css", css);
	zip.file("OEBPS/img/a.png", new Uint8Array([137, 80, 78, 71]));
	return zip.generateAsync({ type: "arraybuffer" });
}

describe("openEpub", () => {
	// happy-dom, unlike a browser's DOMParser, fetches <link> stylesheets; the fixtures must stay offline.
	beforeAll(() => {
		const settings = (window as unknown as { happyDOM: { settings: Record<string, boolean> } })
			.happyDOM.settings;
		settings.disableCSSFileLoading = true;
		settings.disableJavaScriptFileLoading = true;
		settings.disableIframePageLoading = true;
		settings.handleDisabledFileLoadingAsSuccess = true;
	});

	it("strips active content and remote loads, inlines the book's own CSS and images", async () => {
		const chapter = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="../style.css"/><link rel="stylesheet" href="https://evil.invalid/x.css"/><base href="https://evil.invalid/"/></head><body onload="x()"><script>x()</script><p onclick="y()" style="background:url(https://evil.invalid/t.png)">Text</p><img src="../img/a.png" alt="A"/><img src="https://evil.invalid/p.png" srcset="https://evil.invalid/p2.png 2x"/><iframe src="https://evil.invalid/"/></body></html>`;
		const source = await openEpub(
			await epub(
				"",
				chapter,
				'@import url("https://evil.invalid/i.css"); p { color: red; background: url(https://evil.invalid/b.png) }',
			),
		);
		const html = source.docs[0].html;
		expect(source.docs[0].mime).toBe("application/xhtml+xml");
		expect(html).not.toMatch(/<script|onload|onclick|<base|<iframe|<link|@import|evil\.invalid/);
		expect(html).toContain("color: red");
		expect(html).toContain("Content-Security-Policy");
		expect(html).toMatch(/src="blob:/);
		expect(html).toContain("Text");
		source.dispose();
	});

	it("falls back to HTML parsing for a document that is not well-formed XML", async () => {
		const source = await openEpub(await epub("", "<html><body><p>one<p>two</body></html>"));
		expect(source.docs[0].mime).toBe("text/html");
		expect(source.docs[0].html).toContain("two");
	});

	it("keeps the unsanitized body text as the loss reference", async () => {
		const source = await openEpub(
			await epub(
				"",
				'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>kept</p><object data="x.svg">fallback text</object><script>code()</script></body></html>',
			),
		);
		expect(source.docs[0].html).not.toContain("fallback text");
		expect(source.docs[0].sourceText).toContain("fallback text");
		expect(source.docs[0].sourceText).not.toContain("code()");
		expect(source.skipped).toEqual([]);
	});

	it("refuses a fixed-layout book", async () => {
		await expect(
			openEpub(await epub('<meta property="rendition:layout">pre-paginated</meta>', "<html/>")),
		).rejects.toBeInstanceOf(FixedLayoutError);
	});
});
