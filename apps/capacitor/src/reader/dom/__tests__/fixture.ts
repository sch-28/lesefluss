import {
	type Block,
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	type TextOffset,
	textOffset,
	WordIndex,
} from "@lesefluss/core";
import { type BookModel, buildSections } from "../../model/book-model";

/** Builds canonical text piece by piece and hands back each piece's range. */
export class TextBuilder {
	text = "";

	add(piece: string): { start: TextOffset; end: TextOffset } {
		const start = textOffset(this.text.length);
		this.text += piece;
		return { start, end: textOffset(this.text.length) };
	}
}

/** Loosely typed on purpose: tests pass plain numbers and markup the types forbid. */
export function markupOf(partial: object): BookMarkup {
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: [],
		marks: [],
		headings: [],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
		...partial,
	};
}

/** A model over markup used as given, unparsed, as hostile or future markup would arrive. */
export function modelOf(text: string, markup: BookMarkup, maxWords?: number): BookModel {
	const index = WordIndex.build(text);
	const wordChars = new Int32Array(index.wordCount);
	for (let w = 0; w < wordChars.length; w++) wordChars[w] = index.charOf(w);
	return { text, markup, wordChars, sections: buildSections(text, markup, wordChars, maxWords) };
}

export function block(kind: string, range: { start: number; end: number }, extra = {}): Block {
	return { kind, start: range.start, end: range.end, ...extra } as Block;
}

const mathNode = {
	tag: "math",
	children: [
		{
			tag: "msup",
			children: [
				{ tag: "mi", children: ["x"] },
				{ tag: "mn", children: ["2"] },
			],
		},
	],
};

/** One section holding every block kind and mark type of format v1, nested where the format nests. */
export function everythingBook(): BookModel {
	const t = new TextBuilder();
	const heading = t.add("Chapter One");
	t.add("\n\n");
	const p1 = t.add("It was a dark and stormy night, ");
	const em = { start: p1.start + 9, end: p1.start + 13 };
	const strong = { start: p1.start + 11, end: p1.start + 22 };
	const rest = t.add("x2 H2O 1st struck code TATE עברית link here jump note1 漢字 x squared.");
	const at = (word: string) => {
		const start = t.text.indexOf(word, rest.start);
		return { start, end: start + word.length };
	};
	t.add("\n\n");
	const loose = t.add("Loose text between blocks.");
	t.add("\n\n");
	const q1 = t.add("Quoted one.");
	t.add("\n");
	const q2 = t.add("Quoted two.");
	t.add("\n\n");
	const li1 = t.add("First item");
	t.add("\n");
	const li2a = t.add("Second item");
	t.add("\n");
	const nested = t.add("Nested item");
	t.add("\n\n");
	const dt = t.add("Term");
	t.add("\n");
	const dd = t.add("Its definition.");
	t.add("\n\n");
	const v1 = t.add("The woods are lovely,");
	t.add("\n");
	const v2 = t.add("dark and deep,");
	t.add("\n");
	const v3 = t.add("but I have promises");
	t.add("\n\n");
	const speaker = t.add("HAMLET.");
	t.add("\n");
	const speech = t.add("To be, or not to be.");
	t.add("\n");
	const direction = t.add("Exit.");
	t.add("\n\n");
	const epigraph = t.add("All happy families are alike.");
	t.add("\n\n");
	const aside = t.add("A sidebar remark.");
	t.add("\n\n");
	const pre = t.add("  indented\n    code");
	t.add("\n\n");
	const caption = t.add("Table 1");
	t.add("\n");
	const th1 = t.add("Name");
	t.add(" ");
	const th2 = t.add("Age");
	t.add("\n");
	const td1 = t.add("Ann and Bo");
	t.add("\n\n");
	const math = t.add("x squared");
	t.add("\n\n");
	const figCaption = t.add("A map of the island.");
	t.add("\n\n");
	const scene = t.add("* * *");
	t.add("\n\n");
	const footnote = t.add("The note text.");
	t.add("\n\n");
	const generic = t.add("Inside a section.");
	t.add("\n\n");
	const rtl = t.add("مرحبا بالعالم");
	t.add("\n\n");
	const unknown = t.add("Scrolling marquee.");

	const span = (a: { start: number }, b: { end: number }) => ({ start: a.start, end: b.end });
	const markup = markupOf({
		headings: [{ ...heading, level: 2 }],
		blocks: [
			block("paragraph", heading),
			block("paragraph", span(p1, rest)),
			block("quote", span(q1, q2), {
				children: [block("paragraph", q1), block("paragraph", q2)],
			}),
			block("list", span(li1, nested), {
				ordered: true,
				startNumber: 3,
				children: [
					block("listItem", li1, { marker: "★" }),
					block("listItem", span(li2a, nested), {
						children: [
							block("paragraph", li2a),
							block("list", nested, { children: [block("listItem", nested)] }),
						],
					}),
				],
			}),
			block("definitionList", span(dt, dd), {
				children: [block("definitionTerm", dt), block("definitionDetails", dd)],
			}),
			block("verseGroup", span(v1, v3), {
				children: [
					block("verseLine", v1, { indent: 1 }),
					block("verseLine", v2, { indent: 2 }),
					block("verseLine", v3, { indent: 3 }),
				],
			}),
			block("drama", speaker, { part: "speaker" }),
			block("drama", speech, { part: "speech" }),
			block("drama", direction, { part: "direction" }),
			block("epigraph", epigraph, { align: "right" }),
			block("aside", aside),
			block("preformatted", pre),
			block("table", span(caption, td1), {
				children: [
					block("caption", caption),
					block("tableRow", span(th1, th2), {
						children: [
							block("tableCell", th1, { header: true }),
							block("tableCell", th2, { header: true }),
						],
					}),
					block("tableRow", td1, { children: [block("tableCell", td1, { colSpan: 2 })] }),
				],
			}),
			block("math", math, { math: mathNode }),
			block("figure", figCaption, {
				role: "illustration",
				width: 640,
				height: 480,
				children: [block("caption", figCaption)],
			}),
			block("sceneBreak", scene, { align: "center" }),
			block("footnote", footnote, { id: "n1", label: "1." }),
			block("generic", generic, { tag: "section" }),
			block("paragraph", rtl, { dir: "rtl", lang: "ar" }),
			block("marquee", unknown),
		],
		marks: [
			{ type: "em", ...em },
			{ type: "strong", ...strong },
			{ type: "sup", start: at("x2").start + 1, end: at("x2").end },
			{ type: "sub", start: at("H2O").start + 1, end: at("H2O").start + 2 },
			{ type: "smallCaps", ...at("1st") },
			{ type: "strike", ...at("struck") },
			{ type: "code", ...at("code") },
			{ type: "textCombine", ...at("TATE") },
			{ type: "lang", lang: "he", dir: "rtl", ...at("עברית") },
			{ type: "link", href: "https://example.org/a", ...at("link") },
			{ type: "internalLink", target: q1.start, ...at("jump") },
			{ type: "footnoteRef", id: "n1", ...at("note1") },
			{ type: "ruby", text: "かんじ", ...at("漢字") },
			{ type: "math", math: mathNode, ...at("x squared.") },
			{ type: "blink", ...at("here") },
		],
		imageAnchors: [
			{ at: figCaption.start, image: "map", alt: "Map" },
			{ at: loose.start, image: "loose" },
		],
	});
	return modelOf(t.text, markup);
}

export const payload = "window.__pwned = (window.__pwned ?? 0) + 1";

export function hostileBook() {
	const t = new TextBuilder();
	const script = t.add(`<script>${payload}</script><img src=x onerror="${payload}">`);
	t.add("\n\n");
	const tagged = t.add("Generic block claiming to be a script.");
	t.add("\n\n");
	const kind = t.add("Block whose kind is script.");
	t.add("\n\n");
	const links = t.add("one two three four five six");
	const word = (w: string) => {
		const start = t.text.indexOf(w, links.start);
		return { start, end: start + w.length };
	};
	t.add("\n\n");
	const math = t.add("formula");
	t.add("\n\n");
	const note = t.add("Footnote body.");
	t.add("\n\n");
	const fig = t.add("Figure caption.");

	const markup = markupOf({
		blocks: [
			block("paragraph", script, { onclick: payload, style: "background:url(javascript:x)" }),
			block("generic", tagged, { tag: "script", lang: 'en" onload="x', dir: "javascript:" }),
			block("script", kind, {
				align: "left;background:url(javascript:x)",
				writingMode: "expression(x)",
			}),
			block("paragraph", links),
			block("math", math, {
				math: {
					tag: "math",
					attrs: { onload: payload, href: "javascript:x", display: "block" },
					children: [
						{ tag: "script", children: [payload] },
						{
							tag: "mtext",
							attrs: { onclick: payload, xlinkHref: "javascript:x" },
							children: ["<b>x</b>"],
						},
						{ tag: "foreignObject", children: [{ tag: "mi", children: ["y"] }] },
					],
				},
			}),
			block("footnote", note, {
				id: '"><img src=x onerror=x>',
				label: `<img src=x onerror="${payload}">`,
			}),
			block("figure", fig, { width: "100%;x", height: -1, children: [block("caption", fig)] }),
		],
		marks: [
			{ type: "link", href: "javascript:alert(1)", ...word("one") },
			{ type: "link", href: " JaVaScRiPt:alert(1)", ...word("two") },
			{ type: "link", href: "data:text/html,<script>alert(1)</script>", ...word("three") },
			{ type: "link", href: "vbscript:x", ...word("four") },
			{ type: "ruby", text: `<img src=x onerror="${payload}">`, ...word("five") },
			{ type: "lang", lang: "x onmouseover=y", dir: "sideways", ...word("six") },
		],
		imageAnchors: [
			{ at: fig.start, image: "evil-js" },
			{ at: fig.start, image: "evil-remote" },
			{ at: fig.start, image: "evil-svg-html" },
			{ at: fig.start, image: "ok" },
		],
	});
	return { text: t.text, markup };
}
