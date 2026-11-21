import { describe, expect, it } from "vitest";
import {
	type Block,
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	checkBookMarkup,
	isTextOffsetBoundary,
	MAX_MARKUP_DEPTH,
	type Mark,
	parseBookMarkup,
	serializeBookMarkup,
	type TextOffset,
	textOffset,
} from "../book-format";

const o = textOffset;

function rangeOf(text: string, part: string, from = 0): { start: TextOffset; end: TextOffset } {
	const at = text.indexOf(part, from);
	if (at < 0) throw new Error(`"${part}" not in text`);
	return { start: o(at), end: o(at + part.length) };
}

const TEXT = [
	"Chapter One",
	"Call me Ishmael. Some years ago, never mind how long.",
	"漢字 is ruby, 縦書き is vertical, 12 combines.",
	"Roses are red",
	"Violets are blue",
	"HAMLET",
	"To be, or not to be.",
	"Exit.",
	"Name Value",
	"x squared",
	"* * *",
	"1 A note.",
].join("\n");

function everyKindMarkup(text: string): BookMarkup {
	const whole = { start: o(0), end: o(text.length) };
	const blocks: Block[] = [
		{
			kind: "generic",
			tag: "section",
			...whole,
			children: [
				{ kind: "paragraph", ...rangeOf(text, "Call me Ishmael."), align: "right", dir: "rtl" },
				{
					kind: "quote",
					...rangeOf(text, "Some years ago"),
					children: [{ kind: "epigraph", ...rangeOf(text, "Some years ago") }],
				},
				{
					kind: "aside",
					...rangeOf(text, "漢字 is ruby, 縦書き is vertical, 12 combines."),
					writingMode: "vertical-rl",
					lang: "ja",
				},
				{
					kind: "verseGroup",
					start: rangeOf(text, "Roses").start,
					end: rangeOf(text, "blue").end,
					children: [
						{ kind: "verseLine", ...rangeOf(text, "Roses are red") },
						{ kind: "verseLine", indent: 2, ...rangeOf(text, "Violets are blue") },
					],
				},
				{ kind: "drama", part: "speaker", ...rangeOf(text, "HAMLET") },
				{ kind: "drama", part: "speech", ...rangeOf(text, "To be, or not to be.") },
				{ kind: "drama", part: "direction", ...rangeOf(text, "Exit.") },
				{
					kind: "table",
					...rangeOf(text, "Name Value"),
					children: [
						{ kind: "caption", ...rangeOf(text, "Name") },
						{
							kind: "tableRow",
							...rangeOf(text, "Name Value"),
							children: [
								{
									kind: "tableCell",
									header: true,
									colSpan: 2,
									rowSpan: 3,
									...rangeOf(text, "Name"),
								},
								{ kind: "tableCell", ...rangeOf(text, "Value") },
							],
						},
					],
				},
				{
					kind: "math",
					...rangeOf(text, "x squared"),
					math: {
						tag: "math",
						attrs: { display: "block" },
						children: [
							{
								tag: "msup",
								children: [
									{ tag: "mi", children: ["x"] },
									{ tag: "mn", children: ["2"] },
								],
							},
						],
					},
				},
				{
					kind: "list",
					ordered: true,
					startNumber: 3,
					...rangeOf(text, "Name Value"),
					children: [{ kind: "listItem", marker: "iii.", ...rangeOf(text, "Name Value") }],
				},
				{
					kind: "definitionList",
					...rangeOf(text, "Name Value"),
					children: [
						{ kind: "definitionTerm", ...rangeOf(text, "Name") },
						{ kind: "definitionDetails", ...rangeOf(text, "Value") },
					],
				},
				{ kind: "preformatted", ...rangeOf(text, "Exit.") },
				{
					kind: "figure",
					role: "diagram",
					width: 640,
					height: 480,
					...rangeOf(text, "x squared"),
					children: [{ kind: "caption", ...rangeOf(text, "x squared") }],
				},
				{ kind: "sceneBreak", ...rangeOf(text, "* * *") },
				{ kind: "footnote", id: "fn1", label: "1", ...rangeOf(text, "1 A note.") },
			],
		},
	];
	const marks: Mark[] = [
		{ type: "em", ...rangeOf(text, "Ishmael") },
		{ type: "strong", ...rangeOf(text, "Call") },
		{ type: "smallCaps", ...rangeOf(text, "HAMLET") },
		{ type: "sup", ...rangeOf(text, "2 c") },
		{ type: "sub", ...rangeOf(text, "1 A") },
		{ type: "code", ...rangeOf(text, "Value") },
		{ type: "strike", ...rangeOf(text, "never mind") },
		{ type: "ruby", text: "かんじ", ...rangeOf(text, "漢字") },
		{ type: "textCombine", ...rangeOf(text, "12") },
		{ type: "link", href: "https://example.org/moby?x=1", ...rangeOf(text, "Some years") },
		{ type: "internalLink", target: rangeOf(text, "1 A note.").start, ...rangeOf(text, "long") },
		{ type: "footnoteRef", id: "fn1", ...rangeOf(text, "long") },
		{ type: "lang", lang: "ar", dir: "rtl", ...rangeOf(text, "Exit") },
		{
			type: "math",
			math: {
				tag: "math",
				children: [{ tag: "mi", attrs: { mathvariant: "bold" }, children: ["x"] }],
			},
			...rangeOf(text, "x", text.indexOf("x squared")),
		},
	];
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks,
		marks,
		headings: [{ level: 1, ...rangeOf(text, "Chapter One") }],
		chapters: [
			{ title: "Chapter One", start: o(0) },
			{ title: "Two", start: rangeOf(text, "HAMLET").start, level: 1 },
		],
		imageAnchors: [
			{ at: rangeOf(text, "x squared").start, image: "OEBPS/fig1.png", alt: "A curve" },
		],
		pageBreaks: [{ at: rangeOf(text, "Roses").start, label: "xii" }],
	};
}

function kindsIn(blocks: Block[]): string[] {
	return blocks.flatMap((b) => [b.kind, ...kindsIn(b.children ?? [])]);
}

describe("book format round trip", () => {
	it("keeps every block kind, mark, heading, chapter, link and image anchor", () => {
		const markup = everyKindMarkup(TEXT);
		expect(new Set(kindsIn(markup.blocks))).toEqual(
			new Set([
				"generic",
				"paragraph",
				"quote",
				"epigraph",
				"aside",
				"verseGroup",
				"verseLine",
				"drama",
				"table",
				"caption",
				"tableRow",
				"tableCell",
				"math",
				"list",
				"listItem",
				"definitionList",
				"definitionTerm",
				"definitionDetails",
				"preformatted",
				"figure",
				"sceneBreak",
				"footnote",
			]),
		);
		const parsed = parseBookMarkup(serializeBookMarkup(markup), TEXT);
		expect(parsed).toEqual(markup);
		expect(checkBookMarkup(JSON.parse(serializeBookMarkup(markup)), TEXT)).toEqual({
			ok: true,
			markup,
		});
	});

	it("holds headings out of band, over the heading's own words", () => {
		const markup = everyKindMarkup(TEXT);
		const parsed = parseBookMarkup(serializeBookMarkup(markup), TEXT);
		const heading = parsed?.headings[0];
		expect(heading && TEXT.slice(heading.start, heading.end)).toBe("Chapter One");
	});

	it("leaves a # line in the text as text", () => {
		const text = "# not a heading\nplain";
		const markup: BookMarkup = {
			formatVersion: 1,
			blocks: [{ kind: "preformatted", ...rangeOf(text, "# not a heading") }],
			marks: [],
			headings: [],
			chapters: [],
			imageAnchors: [],
			pageBreaks: [],
		};
		expect(parseBookMarkup(serializeBookMarkup(markup), text)?.headings).toEqual([]);
	});
});

describe("UTF-16 offsets", () => {
	const text = "𝔐oby 👩‍👩‍👧 café é 漢𠀋字";

	it("counts code units, so slices of astral and combining text round-trip", () => {
		const parts = ["𝔐oby", "👩‍👩‍👧", "é", "𠀋"];
		const marks: Mark[] = parts.map((p) => ({ type: "em", ...rangeOf(text, p) }));
		const markup: BookMarkup = {
			formatVersion: 1,
			blocks: [{ kind: "paragraph", start: o(0), end: o(text.length) }],
			marks,
			headings: [],
			chapters: [],
			imageAnchors: [{ at: rangeOf(text, "𠀋").end, image: "a.png" }],
			pageBreaks: [],
		};
		expect(rangeOf(text, "𝔐oby")).toEqual({ start: 0, end: 5 });
		const parsed = parseBookMarkup(serializeBookMarkup(markup), text);
		expect(parsed).toEqual(markup);
		expect(parsed?.marks.map((m) => text.slice(m.start, m.end))).toEqual(parts);
	});

	it("never places an offset inside a surrogate pair", () => {
		expect(isTextOffsetBoundary(text, 1)).toBe(false);
		expect(isTextOffsetBoundary(text, 2)).toBe(true);
		// Between a base letter and its combining accent is allowed.
		expect(isTextOffsetBoundary(text, text.indexOf("́"))).toBe(true);
		const split = {
			formatVersion: 1,
			blocks: [],
			marks: [{ type: "em", start: 1, end: 4 }],
		};
		expect(checkBookMarkup(split, text).ok).toBe(false);
		expect(parseBookMarkup(JSON.stringify(split), text)?.marks).toEqual([]);
	});

	it("rejects an offset that is not a count of code units", () => {
		expect(() => textOffset(-1)).toThrow(RangeError);
		expect(() => textOffset(1.5)).toThrow(RangeError);
	});
});

describe("forward compatibility", () => {
	const text = "First paragraph. Second one.";
	const future = JSON.stringify({
		formatVersion: 7,
		blocks: [
			{
				kind: "hologram",
				depth: 3,
				...rangeOf(text, "First paragraph."),
				children: [{ kind: "quote", ...rangeOf(text, "First") }],
			},
			{ kind: "drama", part: "chorus", ...rangeOf(text, "Second one.") },
		],
		marks: [
			{ type: "sparkle", intensity: 9, ...rangeOf(text, "First") },
			{ type: "em", ...rangeOf(text, "Second") },
		],
		futureList: [{ at: 0 }],
	});

	it("reads an unknown block as a paragraph and ignores an unknown mark", () => {
		const parsed = parseBookMarkup(future, text);
		expect(parsed?.formatVersion).toBe(7);
		expect(parsed?.blocks).toEqual([
			{
				kind: "paragraph",
				...rangeOf(text, "First paragraph."),
				children: [{ kind: "quote", ...rangeOf(text, "First") }],
			},
			{ kind: "paragraph", ...rangeOf(text, "Second one.") },
		]);
		expect(parsed?.marks).toEqual([{ type: "em", ...rangeOf(text, "Second") }]);
	});

	it("keeps an unknown block's kind and range on the server, without its other fields", () => {
		const raw = JSON.parse(future);
		const checked = checkBookMarkup({ ...raw, blocks: [raw.blocks[0]] }, text);
		expect(checked.ok && checked.markup.blocks[0]).toEqual({
			kind: "hologram",
			...rangeOf(text, "First paragraph."),
			children: [{ kind: "quote", ...rangeOf(text, "First") }],
		});
		expect(checked.ok && checked.markup.marks[0]).toEqual({
			type: "sparkle",
			...rangeOf(text, "First"),
		});
	});

	it("reads an unreadable formula as a paragraph", () => {
		const parsed = parseBookMarkup(
			JSON.stringify({
				formatVersion: 1,
				blocks: [{ kind: "math", start: 0, end: 5, math: { tag: "script", children: ["x"] } }],
			}),
			text,
		);
		expect(parsed?.blocks).toEqual([{ kind: "paragraph", start: 0, end: 5 }]);
	});

	it("returns null for markup it cannot read at all", () => {
		expect(parseBookMarkup("not json")).toBeNull();
		expect(parseBookMarkup("[]")).toBeNull();
		expect(parseBookMarkup(JSON.stringify({ blocks: [] }))).toBeNull();
	});
});

describe("server intake check", () => {
	const text = "Some linked text here.";
	const withMark = (mark: unknown) => ({ formatVersion: 1, blocks: [], marks: [mark] });

	it.each([
		"javascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"file:///etc/passwd",
		"//example.org",
		"https://exa mple.org",
		"https://a\u0001b.org",
		"https://\u202eevil.org",
		"https://a\u200bb.org",
		"https://a.org/\u061cx",
		"https://a\u00adb.org",
		"https://a.org/\u0085",
		"https://trusted.example@evil.org",
		`https://example.org/${"a".repeat(2000)}`,
	])("refuses the link %s", (href) => {
		expect(checkBookMarkup(withMark({ type: "link", href, start: 0, end: 4 }), text).ok).toBe(
			false,
		);
	});

	it("refuses a format version its database column cannot hold", () => {
		expect(checkBookMarkup({ formatVersion: 2_147_483_647, blocks: [] }, text).ok).toBe(true);
		expect(checkBookMarkup({ formatVersion: 2_147_483_648, blocks: [] }, text).ok).toBe(false);
		expect(checkBookMarkup({ formatVersion: 1.5, blocks: [] }, text).ok).toBe(false);
	});

	it("takes http(s) and internal links", () => {
		expect(
			checkBookMarkup(
				withMark({ type: "link", href: "HTTP://example.org", start: 0, end: 4 }),
				text,
			).ok,
		).toBe(true);
		expect(
			checkBookMarkup(withMark({ type: "internalLink", target: 10, start: 0, end: 4 }), text).ok,
		).toBe(true);
		expect(
			checkBookMarkup(withMark({ type: "internalLink", target: 999, start: 0, end: 4 }), text).ok,
		).toBe(false);
	});

	it("refuses MathML outside the allowlist", () => {
		const math = (node: unknown) => ({
			formatVersion: 1,
			blocks: [{ kind: "math", start: 0, end: 4, math: node }],
		});
		expect(checkBookMarkup(math({ tag: "math", children: [{ tag: "script" }] }), text).ok).toBe(
			false,
		);
		expect(checkBookMarkup(math({ tag: "math", attrs: { href: "javascript:x" } }), text).ok).toBe(
			false,
		);
		expect(checkBookMarkup(math({ tag: "math", attrs: { onclick: "x" } }), text).ok).toBe(false);
		expect(
			checkBookMarkup(math({ tag: "math", children: [{ tag: "mi", children: ["x"] }] }), text).ok,
		).toBe(true);
	});

	it("refuses ranges past the text, inverted ranges and children outside their parent", () => {
		expect(checkBookMarkup(withMark({ type: "em", start: 0, end: 999 }), text).ok).toBe(false);
		expect(checkBookMarkup(withMark({ type: "em", start: 5, end: 2 }), text).ok).toBe(false);
		const stray = {
			formatVersion: 1,
			blocks: [
				{ kind: "quote", start: 0, end: 4, children: [{ kind: "paragraph", start: 2, end: 9 }] },
			],
		};
		expect(checkBookMarkup(stray, text).ok).toBe(false);
		expect(parseBookMarkup(JSON.stringify(stray), text)?.blocks).toEqual([
			{ kind: "quote", start: 0, end: 4 },
		]);
	});

	it("refuses nesting past the depth cap", () => {
		let block: Record<string, unknown> = { kind: "paragraph", start: 0, end: 4 };
		for (let i = 0; i <= MAX_MARKUP_DEPTH + 1; i++)
			block = { kind: "quote", start: 0, end: 4, children: [block] };
		expect(checkBookMarkup({ formatVersion: 1, blocks: [block] }, text).ok).toBe(false);
	});

	it.each([
		"a\u0000b",
		"\ud800",
		"x\udc00",
	])("refuses a string Postgres cannot store: %j", (bad) => {
		expect(checkBookMarkup(withMark({ type: "ruby", text: bad, start: 0, end: 4 }), text).ok).toBe(
			false,
		);
		const math = { tag: "math", children: [{ tag: "mi", children: [bad] }] };
		expect(checkBookMarkup(withMark({ type: "math", math, start: 0, end: 4 }), text).ok).toBe(
			false,
		);
		expect(checkBookMarkup(withMark({ type: "ruby", text: "😀", start: 0, end: 4 }), text).ok).toBe(
			true,
		);
	});

	it("refuses a bad envelope and drops fields it does not know", () => {
		expect(checkBookMarkup(null, text).ok).toBe(false);
		expect(checkBookMarkup({ formatVersion: 0 }, text).ok).toBe(false);
		expect(checkBookMarkup({ formatVersion: 1, blocks: {} }, text).ok).toBe(false);
		const checked = checkBookMarkup(
			{
				formatVersion: 1,
				blocks: [{ kind: "paragraph", start: 0, end: 4, onclick: "x" }],
				extra: 1,
			},
			text,
		);
		expect(checked).toEqual({
			ok: true,
			markup: {
				formatVersion: 1,
				blocks: [{ kind: "paragraph", start: 0, end: 4 }],
				marks: [],
				headings: [],
				chapters: [],
				imageAnchors: [],
				pageBreaks: [],
			},
		});
	});
});
