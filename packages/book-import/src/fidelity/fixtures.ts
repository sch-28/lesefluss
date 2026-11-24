import type { BlockKind, MarkType } from "@lesefluss/core";
import {
	type EpubFixture,
	LANDSCAPE_PNG_BASE64,
	strayAnchorFixture,
} from "../test-fixtures/build-epub";
import type { RunExpectation } from "./metrics";

export type FixtureLicence = "synthetic" | "CC0-1.0";

export interface FidelityFixture {
	name: string;
	source: { origin: string; licence: FixtureLicence };
	epub: EpubFixture;
	expect: RunExpectation[];
}

const css = (text: string) => [{ href: "css/book.css", mediaType: "text/css", text }];
const LINK = '<link rel="stylesheet" href="../css/book.css"/>';
const SYNTHETIC = { origin: "written for this repo", licence: "synthetic" } as const;

function synthetic(
	name: string,
	body: string,
	expect: RunExpectation[],
	extra: Partial<EpubFixture> & { stylesheet?: string } = {},
): FidelityFixture {
	const { stylesheet, ...rest } = extra;
	return {
		name,
		source: SYNTHETIC,
		expect,
		epub: {
			title: name,
			opfDir: "OEBPS",
			...(stylesheet !== undefined && { files: css(stylesheet) }),
			chapters: [
				{
					id: "c1",
					href: "text/c1.xhtml",
					title: name,
					...(stylesheet !== undefined && { head: LINK }),
					body,
				},
			],
			...rest,
		},
	};
}

export const SYNTHETIC_FIXTURES: FidelityFixture[] = [
	synthetic(
		"indesign-class-styles",
		'<p class="Basic-Paragraph">She said <span class="CharOverride-1">never</span> again, and <span class="CharOverride-2">meant</span> it.</p>' +
			'<p class="Basic-Paragraph ParaOverride-1">A centred line.</p>' +
			'<p class="Basic-Paragraph">The <span class="CharOverride-3">Times</span> printed it<span class="CharOverride-4">2</span>.</p>',
		[
			{ text: "never", mark: "em" },
			{ text: "meant", mark: "strong" },
			{ text: "She said", mark: "em", absent: true },
			{ text: "A centred line.", block: "paragraph", align: "center" },
			{ text: "Times", mark: "smallCaps" },
			{ text: "2", mark: "sup" },
		],
		{
			stylesheet:
				"p.Basic-Paragraph { font-style: normal; text-align: justify } " +
				"span.CharOverride-1 { font-style: italic } span.CharOverride-2 { font-weight: bold } " +
				"p.ParaOverride-1 { text-align: center } span.CharOverride-3 { font-variant: small-caps } " +
				"span.CharOverride-4 { vertical-align: super; font-size: 0.6em }",
		},
	),
	synthetic(
		"calibre-class-styles",
		'<div class="calibre"><p class="calibre1">A <span class="calibre5">slanted</span> and <span class="calibre9">heavy</span> word, ' +
			'<span class="calibre7">Caps</span>, <span class="calibre12">struck</span>, <span class="calibre14">mono</span> and H<span class="calibre16">2</span>O.</p></div>',
		[
			{ text: "slanted", mark: "em" },
			{ text: "heavy", mark: "strong" },
			{ text: "Caps", mark: "smallCaps" },
			{ text: "struck", mark: "strike" },
			{ text: "mono", mark: "code" },
			{ text: "2", mark: "sub" },
			{ text: "A", mark: "em", absent: true },
		],
		{
			stylesheet:
				".calibre { display: block } .calibre1 { display: block; margin: 0 0 1em } " +
				".calibre5 { font-style: italic } .calibre9 { font-weight: bold } " +
				".calibre7 { font-variant: small-caps } .calibre12 { text-decoration: line-through } " +
				".calibre14 { font-family: monospace } .calibre16 { vertical-align: sub; font-size: 0.75em }",
		},
	),
	synthetic(
		"inline-marks",
		"<p>An <em>em</em>, an <i>i</i>, a <strong>strong</strong>, a <b>b</b>, x<sup>2</sup>, H<sub>2</sub>O, " +
			'<code>code()</code>, <s>gone</s>, <del>deleted</del>, <span style="font-variant: small-caps">Smallcaps</span>, ' +
			'<span lang="de">Straße</span> and <span lang="ar" dir="rtl">كتاب</span>.</p>',
		[
			{ text: "em", mark: "em" },
			{ text: "i", mark: "em" },
			{ text: "strong", mark: "strong" },
			{ text: "b", nth: 0, mark: "strong" },
			{ text: "2", nth: 0, mark: "sup" },
			{ text: "2", nth: 1, mark: "sub" },
			{ text: "code()", mark: "code" },
			{ text: "gone", mark: "strike" },
			{ text: "deleted", mark: "strike" },
			{ text: "Smallcaps", mark: "smallCaps" },
			{ text: "Straße", mark: "lang" },
			{ text: "كتاب", mark: "lang" },
		],
	),
	synthetic(
		"verse-indents",
		'<div class="poem"><p>Line one,</p><p class="i1">line two,</p><p class="i2">line three,</p><p class="i3">line four.</p></div>' +
			'<div class="poem"><div class="stanza"><p>Second stanza,</p><p class="i1">indented.</p></div></div>',
		[
			{ text: "Line one,", block: "verseLine" },
			{ text: "line two,", block: "verseLine", indent: 1 },
			{ text: "line three,", block: "verseLine", indent: 2 },
			{ text: "line four.", block: "verseLine", indent: 3 },
			{ text: "Line one,", block: "verseGroup" },
			{ text: "indented.", block: "verseLine", indent: 1 },
		],
		{ stylesheet: ".i1 { margin-left: 1em } .i2 { margin-left: 2em } .i3 { margin-left: 3em }" },
	),
	synthetic(
		"ruby-vertical",
		"<p><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp>字<rp>(</rp><rt>じ</rt><rp>)</rp></ruby>を読む。" +
			'<span class="tcy">12</span>月<span class="tcy">25</span>日。</p>' +
			"<p>吾輩は猫である。名前はまだ無い。</p>",
		[
			{ text: "漢", mark: "ruby" },
			{ text: "字", mark: "ruby" },
			{ text: "12", mark: "textCombine" },
			{ text: "漢", block: "paragraph", writingMode: "vertical-rl" },
		],
		{
			stylesheet: "html, body { writing-mode: vertical-rl } .tcy { text-combine-upright: all }",
			language: "ja",
		},
	),
	synthetic(
		"mathml",
		'<p>Inline <math xmlns="http://www.w3.org/1998/Math/MathML" alttext="x squared"><msup><mi>x</mi><mn>2</mn></msup></math> grows.</p>' +
			'<math xmlns="http://www.w3.org/1998/Math/MathML" display="block" alttext="a over b"><mfrac><mi>a</mi><mi>b</mi></mfrac></math>' +
			'<p>And <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>y</mi><mo>+</mo><mn>1</mn></math> without alttext.</p>',
		[
			{ text: "x squared", mark: "math" },
			{ text: "a over b", block: "math" },
		],
	),
	synthetic(
		"table-spans",
		'<table><caption>Results</caption><thead><tr><th>Name</th><th colspan="2">Score</th></tr></thead>' +
			'<tbody><tr><td rowspan="2">Ann</td><td>10</td><td>12</td></tr><tr><td>11</td><td>13</td></tr></tbody></table>',
		[
			{ text: "Results", block: "caption" },
			{ text: "Name", block: "tableCell" },
			{ text: "Ann", block: "tableRow" },
			{ text: "Ann", block: "table" },
		],
	),
	synthetic(
		"footnotes-and-links",
		'<p id="top">A claim<a epub:type="noteref" href="#n1">1</a> and <a href="https://example.com/source">a source</a>, ' +
			'see <a href="#later">later</a>.</p><p id="later">Later text.</p>' +
			'<aside epub:type="footnote" id="n1"><p>The note itself.</p></aside>',
		[
			{ text: "1", mark: "footnoteRef" },
			{ text: "a source", mark: "link" },
			{ text: "later", mark: "internalLink" },
			{ text: "The note itself.", block: "footnote" },
		],
	),
	synthetic(
		"blank-cells-and-plain-notes",
		"<table><tr><th>Year</th><th>Event</th><th>Note</th></tr>" +
			"<tr><td>1801</td><td></td><td>quiet</td></tr><tr><td></td><td></td><td></td></tr>" +
			"<tr><td>1803</td><td>war</td><td></td></tr></table>" +
			'<p>As noted<a epub:type="noteref" href="#n2">2</a> before.</p>' +
			'<ol><li id="n2"><p>A note that is a plain list item.</p></li></ol>',
		[
			{ text: "2", mark: "internalLink" },
			{ text: "2", mark: "footnoteRef", absent: true },
			{ text: "quiet", block: "tableCell" },
		],
	),
	synthetic(
		"endnotes-in-own-file",
		'<p>A claim<a epub:type="noteref" href="endnotes.xhtml#note-1">1</a> made early.</p>',
		[
			{ text: "1", mark: "footnoteRef" },
			{ text: "1", mark: "internalLink", absent: true },
			{ text: "The endnote itself.", block: "footnote" },
		],
		{
			chapters: [
				{
					id: "c1",
					href: "text/c1.xhtml",
					title: "One",
					body: '<p>A claim<a epub:type="noteref" href="endnotes.xhtml#note-1">1</a> made early.</p>',
				},
				{
					id: "endnotes",
					href: "text/endnotes.xhtml",
					title: "Endnotes",
					body: '<section epub:type="endnotes"><ol><li epub:type="endnote" id="note-1"><p>The endnote itself.</p></li></ol></section>',
				},
			],
		},
	),
	synthetic(
		"line-breaks-and-blocks",
		"<p>first<br/>second<br/>third</p><div>alpha</div><div>beta</div><p>one</p><p>two</p>" +
			'<ul><li>apple</li><li>pear</li></ul><ol start="3"><li>third</li></ol>' +
			"<dl><dt>Term</dt><dd>Its meaning.</dd></dl><h2>Heading</h2><p>Body<span>joined</span>word.</p>",
		[
			{ text: "apple", block: "listItem" },
			{ text: "apple", block: "list" },
			{ text: "Term", block: "definitionTerm" },
			{ text: "Its meaning.", block: "definitionDetails" },
			{ text: "Term", block: "definitionList" },
		],
	),
	synthetic(
		"structures",
		'<section epub:type="chapter"><header><h1>Title</h1></header>' +
			'<blockquote epub:type="epigraph"><p>An epigraph.</p></blockquote>' +
			"<blockquote><p>A quotation.</p></blockquote>" +
			"<aside><p>A sidebar.</p></aside>" +
			'<figure><img src="../images/plate.png" alt="A plate"/><figcaption>The plate.</figcaption></figure>' +
			"<pre>  indented\n    code  line</pre>" +
			"<p>Before the break.</p><hr/><p>* * *</p><p>After the break.</p>" +
			"<nav><p>Navigation text.</p></nav><footer><p>Footer text.</p></footer></section>",
		[
			{ text: "An epigraph.", block: "epigraph" },
			{ text: "A quotation.", block: "quote" },
			{ text: "A sidebar.", block: "aside" },
			{ text: "The plate.", block: "caption" },
			{ text: "The plate.", block: "figure" },
			{ text: "indented", block: "preformatted" },
			{ text: "Footer text.", block: "generic" },
		],
		{
			images: [{ href: "images/plate.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" }],
		},
	),
	synthetic(
		"drama",
		'<table epub:type="z3998:drama"><tr><td epub:type="z3998:persona">HAMLET</td><td>To be, or not to be.</td></tr>' +
			'<tr><td></td><td><i epub:type="z3998:stage-direction">Exit.</i></td></tr></table>' +
			'<div class="speech"><p class="speaker">OPHELIA</p><p>Good my lord.</p></div>',
		[{ text: "Exit.", mark: "em" }],
	),
	synthetic(
		"scripts-and-symbols",
		"<p>Война и мир. Ἐν ἀρχῇ ἦν ὁ λόγος. 吾輩は猫である。한국어 문장.</p>" +
			"<p>𝔄𝔩𝔭𝔥𝔞 𝄞 🜁 😀 👍🏽 ♀︎ ∑∫√∞ ≠ ≤ → ⇒ ½ № ℃ € ¥ © ®.</p>" +
			"<p>Café and naïve; soft­hyphen; zero​width; non breaking.</p>",
		[],
	),
	{
		name: "htm-adoption-agency",
		source: SYNTHETIC,
		epub: strayAnchorFixture(),
		expect: [],
	},
];

/** Reads a file under `packages/book-import/fixtures/`. */
export type FixtureReader = (path: string) => string;

function seChapter(read: FixtureReader, book: string, chapter: string) {
	return {
		id: chapter,
		href: `text/${chapter}.xhtml`,
		body: "",
		raw: read(`standard-ebooks/${book}/${chapter}.xhtml`),
	};
}

function seBook(read: FixtureReader, book: string): Pick<EpubFixture, "files" | "opfDir"> {
	return {
		opfDir: "epub",
		files: [
			{ href: "css/core.css", mediaType: "text/css", text: read("standard-ebooks/core.css") },
			{
				href: "css/local.css",
				mediaType: "text/css",
				text: read(`standard-ebooks/${book}/local.css`),
			},
		],
	};
}

export function standardEbooksFixtures(read: FixtureReader): FidelityFixture[] {
	const se = (book: string) =>
		({
			origin: `https://github.com/standardebooks/${book}`,
			licence: "CC0-1.0",
		}) as const;
	return [
		{
			name: "se-pride-and-prejudice",
			source: se("jane-austen_pride-and-prejudice"),
			epub: {
				title: "Pride and Prejudice",
				...seBook(read, "pride-and-prejudice"),
				chapters: [
					seChapter(read, "pride-and-prejudice", "chapter-1"),
					seChapter(read, "pride-and-prejudice", "chapter-13"),
				],
			},
			expect: [
				{ text: "You", mark: "em" },
				{ text: "Mr.", mark: "smallCaps", absent: true },
			],
		},
		{
			name: "se-alices-adventures-in-wonderland",
			source: se("lewis-carroll_alices-adventures-in-wonderland"),
			epub: {
				title: "Alice’s Adventures in Wonderland",
				...seBook(read, "alices-adventures-in-wonderland"),
				chapters: [seChapter(read, "alices-adventures-in-wonderland", "chapter-2")],
			},
			expect: [
				{
					text: "Improve his shining tail,",
					block: "verseLine",
					indent: 1,
					computedOnly: true,
				},
				{ text: "“How doth the little crocodile", block: "verseLine" },
				{ text: "With gently smiling jaws!", mark: "em" },
				{ text: "Hearthrug,", block: "verseGroup" },
			],
		},
	];
}

/**
 * Which fixture shows each block kind and mark type of the format. Typed as
 * a full record, so a new kind fails the build until it gets a fixture. A
 * kind the importer does not produce yet names its fixture and why: the
 * fixture still guards that its text survives.
 */
export const BLOCK_COVERAGE: Record<BlockKind, string | { fixture: string; notProduced: string }> =
	{
		paragraph: "inline-marks",
		quote: "structures",
		list: "line-breaks-and-blocks",
		listItem: "line-breaks-and-blocks",
		definitionList: "line-breaks-and-blocks",
		definitionTerm: "line-breaks-and-blocks",
		definitionDetails: "line-breaks-and-blocks",
		verseGroup: "verse-indents",
		verseLine: "verse-indents",
		drama: { fixture: "drama", notProduced: "the converter has no drama detection yet" },
		epigraph: "structures",
		aside: "structures",
		preformatted: "structures",
		table: "table-spans",
		tableRow: "table-spans",
		tableCell: "table-spans",
		caption: "table-spans",
		math: "mathml",
		figure: "structures",
		sceneBreak: "structures",
		footnote: "footnotes-and-links",
		generic: "structures",
	};

export const MARK_COVERAGE: Record<MarkType, string> = {
	em: "inline-marks",
	strong: "inline-marks",
	smallCaps: "indesign-class-styles",
	sup: "inline-marks",
	sub: "inline-marks",
	code: "inline-marks",
	strike: "inline-marks",
	ruby: "ruby-vertical",
	textCombine: "ruby-vertical",
	link: "footnotes-and-links",
	internalLink: "footnotes-and-links",
	footnoteRef: "footnotes-and-links",
	lang: "inline-marks",
	math: "mathml",
};
