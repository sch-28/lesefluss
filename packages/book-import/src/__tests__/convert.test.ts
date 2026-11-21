// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import {
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	checkBookMarkup,
	type Mark,
	textOffset,
} from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { convertSection } from "../convert/convert";
import { createDeclaredStyleOf } from "../convert/declared-style";
import { parseSection, sanitizeSection } from "../convert/sanitize";

async function convert(body: string, css = "", files: Record<string, string> = {}) {
	const source = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title>${css ? `<style>${css}</style>` : ""}</head><body>${body}</body></html>`;
	const parsed = parseSection(source, new DOMParser());
	await sanitizeSection(parsed, "/OEBPS/ch.xhtml", async (p) => files[p] ?? null);
	const bodyEl = parsed.doc.getElementsByTagName("body")[0];
	const out = convertSection(bodyEl, createDeclaredStyleOf(parsed.doc), {
		sectionPath: "/OEBPS/ch.xhtml",
	});
	const markup: BookMarkup = {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: out.blocks,
		marks: out.marks,
		headings: out.headings,
		chapters: [],
		imageAnchors: [],
		pageBreaks: out.pageBreaks.map((p) => ({ at: textOffset(p.at), label: p.label })),
	};
	const check = checkBookMarkup(markup, out.text);
	if (!check.ok) throw new Error(`markup check failed: ${check.reason}`);
	return out;
}

function marked(out: { text: string; marks: Mark[] }, type: Mark["type"]): string[] {
	return out.marks.filter((m) => m.type === type).map((m) => out.text.slice(m.start, m.end));
}

describe("convertSection with the declared cascade", () => {
	it("carries class-only italics and small caps from the book's CSS", async () => {
		const out = await convert(
			'<p>A <span class="it">quiet</span> word and <span class="sc">Rome</span>.</p>',
			".it { font-style: italic } .sc { font-variant: small-caps }",
		);
		expect(out.text).toBe("A quiet word and Rome.");
		expect(marked(out, "em")).toEqual(["quiet"]);
		expect(marked(out, "smallCaps")).toEqual(["Rome"]);
	});

	it("reads class styles from a linked archive stylesheet", async () => {
		const out = await convert(
			'<link rel="stylesheet" href="../css/book.css"/><p>See <i class="x">it</i> <span class="caps">done</span>.</p>',
			"",
			{ "/css/book.css": "@import 'more.css'; .caps { font-variant-caps: small-caps }" },
		);
		expect(marked(out, "smallCaps")).toEqual(["done"]);
		expect(marked(out, "em")).toEqual(["it"]);
	});

	it("turns verse indent classes into verse lines with indents 1 to 3", async () => {
		const out = await convert(
			'<div class="poem"><p>First line,</p><p class="i1">second</p><p class="i2">third</p><p class="i3">fourth</p></div>',
			".i1 { margin-left: 1em } .i2 { margin-left: 2em } .i3 { padding-left: 3em }",
		);
		expect(out.text).toBe("First line,\nsecond\nthird\nfourth");
		const group = out.blocks[0];
		expect(group.kind).toBe("verseGroup");
		if (group.kind !== "verseGroup") return;
		expect(
			(group.children ?? []).map((c) => (c.kind === "verseLine" ? (c.indent ?? 0) : -1)),
		).toEqual([0, 1, 2, 3]);
	});

	it("puts headings out of band, never as a # line", async () => {
		const out = await convert("<h1>Chapter <b>One</b></h1><p>Body.</p>");
		expect(out.text).toBe("Chapter One\n\nBody.");
		expect(out.headings).toEqual([expect.objectContaining({ level: 1, start: 0, end: 11 })]);
		expect(marked(out, "strong")).toEqual([]);
	});

	it("keeps what the legacy importer dropped: aside, figcaption, pre, dl, tables, br", async () => {
		const out = await convert(
			"<aside><p>Side.</p></aside><figure><figcaption>Cap.</figcaption></figure>" +
				"<pre>a  b\nc</pre><dl><dt>T</dt><dd>D</dd></dl>" +
				'<table><tr><th colspan="2">H</th></tr><tr><td>x</td><td>y</td></tr></table><p>one<br/>two</p>',
		);
		expect(out.text).toContain("Side.");
		expect(out.text).toContain("Cap.");
		expect(out.text).toContain("a  b\nc");
		expect(out.text).toContain("one\ntwo");
		const kinds = out.blocks.map((b) => b.kind);
		expect(kinds).toEqual(
			expect.arrayContaining(["aside", "figure", "preformatted", "definitionList", "table"]),
		);
		const table = out.blocks.find((b) => b.kind === "table");
		const header = table?.kind === "table" ? table.children?.[0] : null;
		const cell = header?.kind === "tableRow" ? header.children?.[0] : null;
		expect(cell).toMatchObject({ kind: "tableCell", header: true, colSpan: 2 });
	});

	it("keeps footnotes as definitions plus references", async () => {
		const out = await convert(
			'<p>Text<a epub:type="noteref" href="#n1">1</a>.</p><aside epub:type="footnote" id="n1"><p>The note.</p></aside>',
		);
		const note = out.blocks.find((b) => b.kind === "footnote");
		expect(note).toMatchObject({ id: "/OEBPS/ch.xhtml#n1" });
		expect(out.marks).toContainEqual(
			expect.objectContaining({ type: "footnoteRef", id: "/OEBPS/ch.xhtml#n1" }),
		);
	});

	it("keeps ruby annotations and lang/dir", async () => {
		const out = await convert(
			'<p lang="ja"><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby></p><p dir="rtl">שלום</p>',
		);
		expect(out.text).toBe("漢\n\nשלום");
		expect(out.marks).toContainEqual(
			expect.objectContaining({ type: "ruby", text: "かん", start: 0, end: 1 }),
		);
		expect(out.blocks[0]).toMatchObject({ lang: "ja" });
		expect(out.blocks[1]).toMatchObject({ dir: "rtl" });
	});

	it("keeps MathML as an atomic block with its alt text", async () => {
		const out = await convert(
			'<math xmlns="http://www.w3.org/1998/Math/MathML" display="block" alttext="x squared"><msup><mi>x</mi><mn>2</mn></msup></math>',
		);
		expect(out.text).toBe("x squared");
		expect(out.blocks[0]).toMatchObject({ kind: "math" });
	});

	it("never drops the text of an unknown element and counts it", async () => {
		const out = await convert("<p>Before <blink-x>kept</blink-x> after.</p>");
		expect(out.text).toBe("Before kept after.");
		expect(out.unknownElements.get("blink-x")).toBe(1);
	});

	it("records page-break anchors", async () => {
		const out = await convert('<p>One <span epub:type="pagebreak" id="p7" title="7"/>two.</p>');
		expect(out.pageBreaks).toEqual([expect.objectContaining({ label: "7" })]);
	});
});
