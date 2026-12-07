// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { type BookMarkup, checkBookMarkup } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { htmlFormatParser } from "../parsers/html-format";
import { mdFormatParser } from "../parsers/md-format";
import { pdfFormatParser } from "../parsers/pdf-format";
import { pickParser } from "../parsers/registry";
import { txtFormatParser } from "../parsers/txt-format";
import type { BookPayload, Parser, PdfjsModuleLike } from "../types";
import { MAX_IMPORT_MS, MAX_TEXT_ENTRY_BYTES } from "../utils/import-limits";

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

async function parseWith(parser: Parser, fileName: string, text: string): Promise<BookPayload> {
	const r = await parser.parse({ kind: "bytes", bytes: bytesOf(text), fileName });
	if (!r.markup) throw new Error("no markup");
	expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
	return r;
}

const at = (r: BookPayload, s: string) => {
	const i = r.content.indexOf(s);
	if (i < 0) throw new Error(`"${s}" not in text`);
	return { start: i, end: i + s.length };
};

function marksAt(markup: BookMarkup, start: number): string[] {
	return markup.marks.filter((m) => m.start <= start && m.end > start).map((m) => m.type);
}

describe("book-format TXT", () => {
	const TXT =
		"Chapter 1\n\nFirst line\nsecond line.\n\nNext paragraph.\n\nPart II\n\nChapter 2\n\nEnd.";

	it("keeps every word and the line breaks inside a paragraph", async () => {
		const r = await parseWith(txtFormatParser, "book.txt", TXT);
		expect(r.content).toContain("First line\nsecond line.");
		for (const word of TXT.split(/\s+/)) expect(r.content).toContain(word);
		expect(r.fileFormat).toBe("txt");
		expect(r.importReport).toBeTruthy();
	});

	it("makes chapter and part lines headings and chapters", async () => {
		const r = await parseWith(txtFormatParser, "book.txt", TXT);
		expect(r.markup?.chapters.map((c) => c.title)).toEqual(["Chapter 1", "Part II", "Chapter 2"]);
		expect(r.chapters?.map((c) => c.title)).toEqual(["Chapter 1", "Part II", "Chapter 2"]);
		expect(r.markup?.headings.map((h) => h.level)).toEqual([2, 1, 2]);
		expect(r.content).not.toMatch(/^#/m);
	});

	it.each([
		"Part of me wanted to stay.",
		"Book after book fell from the shelf.",
		"Chapter did end there.",
	])("leaves the sentence %s as text", async (line) => {
		const r = await parseWith(txtFormatParser, "book.txt", `Start.\n\n${line}\n\nEnd.`);
		expect(r.markup?.headings).toEqual([]);
	});

	it("takes a numbered chapter with a short title", async () => {
		const r = await parseWith(
			txtFormatParser,
			"book.txt",
			"CHAPTER XIV. The Storm\n\nRain.\n\nBook Two\n\nSun.",
		);
		expect(r.markup?.chapters.map((c) => c.title)).toEqual(["CHAPTER XIV. The Storm", "Book Two"]);
	});

	it("leaves a chapter-like line inside a paragraph as text", async () => {
		const r = await parseWith(txtFormatParser, "book.txt", "She read\nChapter 9\naloud.\n\nEnd.");
		expect(r.markup?.headings).toEqual([]);
		expect(r.content).toBe("She read\nChapter 9\naloud.\n\nEnd.");
	});

	it("makes each line a paragraph in a file with one long line per paragraph and no blank lines (LESE-382)", async () => {
		const long = (n: number) => `Paragraph ${n} ${"runs on and on ".repeat(8).trim()}.`;
		const r = await parseWith(
			txtFormatParser,
			"book.txt",
			`${long(1)}\nShort reply.\nChapter 2\n${long(3)}\n`,
		);
		expect(r.content).toBe(`${long(1)}\n\nShort reply.\n\nChapter 2\n\n${long(3)}`);
		expect(r.markup?.blocks.filter((b) => b.kind === "paragraph")).toHaveLength(4);
		expect(r.markup?.chapters.map((c) => c.title)).toEqual(["Chapter 2"]);
	});

	it("makes each short line a paragraph in a file without any blank line (LESE-382)", async () => {
		const r = await parseWith(txtFormatParser, "book.txt", "Hello?\nWho is there?\nOnly me.\n");
		expect(r.content).toBe("Hello?\n\nWho is there?\n\nOnly me.");
	});

	it("keeps a hard-wrapped paragraph one paragraph (LESE-382)", async () => {
		const wrapped = "It was a bright cold day in April,\nand the clocks were striking thirteen.";
		const r = await parseWith(txtFormatParser, "book.txt", `${wrapped}\n\nNext.`);
		expect(r.content).toBe(`${wrapped}\n\nNext.`);
		expect(r.markup?.blocks.filter((b) => b.kind === "paragraph")).toHaveLength(2);
	});
});

describe("book-format Markdown", () => {
	const MD = [
		"# The Title",
		"",
		"Some *em* and **strong** and `code` text,  ",
		"broken here.",
		"",
		"## Second",
		"",
		"- one",
		"- two",
		"",
		"1. first",
		"2. second",
		"",
		"```",
		"let x = 1;",
		"```",
		"",
		"> quoted",
		"",
		"<b>raw html</b> stays text",
	].join("\n");

	it("styles emphasis and code, and keeps a hard break", async () => {
		const r = await parseWith(mdFormatParser, "notes.md", MD);
		if (!r.markup) throw new Error("no markup");
		expect(r.fileFormat).toBe("md");
		expect(r.content).toContain("text,\nbroken here.");
		const marks = (s: string) => marksAt(r.markup as BookMarkup, at(r, s).start);
		expect(marks("em")).toEqual(["em"]);
		expect(marks("strong")).toEqual(["strong"]);
		expect(marks("code")).toEqual(["code"]);
	});

	it("puts headings in the chapter list and lists and code in blocks", async () => {
		const r = await parseWith(mdFormatParser, "notes.md", MD);
		if (!r.markup) throw new Error("no markup");
		expect(r.markup.chapters.map((c) => [c.title, c.level])).toEqual([
			["The Title", undefined],
			["Second", 1],
		]);
		expect(r.content).not.toContain("#");
		const blockKinds = r.markup.blocks.map((b) => b.kind);
		expect(blockKinds).toContain("list");
		expect(blockKinds).toContain("quote");
		expect(r.content).toContain("let x = 1;");
		expect(r.content).toContain("<b>raw html</b> stays text");
		expect(r.chapters?.map((c) => c.title)).toEqual(["The Title", "Second"]);
	});

	it("keeps a javascript: link's text and counts it", async () => {
		const r = await parseWith(
			mdFormatParser,
			"notes.md",
			"See [this](javascript:alert(1)) and [that](https://example.com).",
		);
		expect(r.content).toBe("See this and that.");
		expect(r.markup?.marks.filter((m) => m.type === "link")).toHaveLength(1);
		expect(r.importReport?.linksDropped).toBe(1);
	});
});

describe("book-format text, word for word", () => {
	it("keeps every Markdown word, table cells included, in reading order", async () => {
		const md = [
			"# Title",
			"",
			"Intro with *em* text.",
			"",
			"| Name | Role |",
			"| --- | :-: |",
			"| Ann | Pilot |",
			"| Bo **Lee** | Cook |",
			"",
			"- item one",
			"- item two",
			"",
			"Last line.",
		].join("\n");
		const r = await parseWith(mdFormatParser, "t.md", md);
		expect(r.content).toBe(
			"Title\n\nIntro with em text.\n\nName Role\n\nAnn Pilot\nBo Lee Cook\n\nitem one\n\nitem two\n\nLast line.",
		);
	});

	it("keeps every TXT word and its paragraphs as they are", async () => {
		const txt = "Opening line.\n\nA paragraph\nwith a break.\n\n\n\nAfter blank lines.";
		const r = await parseWith(txtFormatParser, "t.txt", txt);
		expect(r.content).toBe("Opening line.\n\nA paragraph\nwith a break.\n\nAfter blank lines.");
	});

	it("keeps every HTML word, table cells and list items included, in reading order", async () => {
		const html =
			"<html><body><h1>Title</h1><p>Intro <em>em</em> text.</p>" +
			"<table><tr><th>Name</th><th>Role</th></tr><tr><td>Ann</td><td>Pilot</td></tr></table>" +
			"<ul><li>item one</li><li>item two</li></ul><p>Last line.</p></body></html>";
		const r = await parseWith(htmlFormatParser, "t.html", html);
		expect(r.content).toBe(
			"Title\n\nIntro em text.\n\nName Role\nAnn Pilot\n\nitem one\n\nitem two\n\nLast line.",
		);
	});
});

describe("book-format HTML", () => {
	it("keeps all of the body, the line breaks and the title, without scripts", async () => {
		const html =
			'<html lang="en"><head><title>A Page</title><meta name="author" content="Ann"><script>alert(1)</script></head>' +
			"<body><nav>Menu text</nav><h1>Heading</h1><p>Line one<br>line two</p><script>stolen()</script>" +
			'<p onclick="stolen()">Go <a href="javascript:stolen()">nowhere</a>.</p><aside>Side note</aside><footer>Foot</footer></body></html>';
		const r = await parseWith(htmlFormatParser, "page.html", html);
		expect(r.title).toBe("A Page");
		expect(r.author).toBe("Ann");
		expect(r.language).toBe("en");
		for (const s of ["Menu text", "Heading", "Line one\nline two", "Side note", "Foot"])
			expect(r.content).toContain(s);
		expect(r.content).not.toContain("alert");
		expect(r.content).not.toContain("stolen");
		expect(r.content).toContain("Go nowhere.");
		expect(r.markup?.marks.some((m) => m.type === "link")).toBe(false);
		expect(r.importReport?.linksDropped).toBe(1);
		expect(r.markup?.chapters.map((c) => c.title)).toEqual(["Heading"]);
	});
});

type FakePage = { lines: string[] };

function stubPdf(pages: FakePage[], outline: unknown[]): PdfjsModuleLike {
	const doc = {
		numPages: pages.length,
		getMetadata: async () => ({ info: { Title: "Paper", Author: "Ada" } }),
		getPage: async (n: number) => ({
			getTextContent: async () => ({
				items: pages[n - 1].lines.map((str, i) => ({
					str,
					transform: [10, 0, 0, 10, 50, 700 - i * 12],
					width: str.length * 5,
					height: 10,
					hasEOL: false,
				})),
			}),
			cleanup: () => undefined,
		}),
		getOutline: async () => outline,
		getDestination: async (name: string) => [{ num: Number(name), gen: 0 }],
		getPageIndex: async (ref: { num: number }) => ref.num,
		destroy: async () => undefined,
	};
	return { getDocument: () => ({ promise: Promise.resolve(doc) }) } as unknown as PdfjsModuleLike;
}

describe("book-format PDF", () => {
	it("turns the outline into chapters at their pages, never into text", async () => {
		const loadPdfjs = async () =>
			stubPdf(
				[
					{ lines: ["Opening words."] },
					{ lines: ["Middle words."] },
					{ lines: ["Closing words."] },
				],
				[
					{
						title: "Outline One",
						dest: "0",
						items: [{ title: "Outline Nested", dest: "1", items: [] }],
					},
					{ title: "Outline Three", dest: "2", items: [] },
				],
			);
		const r = await pdfFormatParser.parse(
			{ kind: "bytes", bytes: bytesOf("%PDF-1.4"), fileName: "paper.pdf" },
			undefined,
			{ loadPdfjs, bookFormat: {} },
		);
		if (!r.markup) throw new Error("no markup");
		expect(checkBookMarkup(r.markup, r.content).ok).toBe(true);
		expect(r.content).not.toContain("Outline");
		expect(r.markup.chapters).toEqual([
			{ title: "Outline One", start: at(r, "Opening").start },
			{ title: "Outline Nested", start: at(r, "Middle").start, level: 1 },
			{ title: "Outline Three", start: at(r, "Closing").start },
		]);
		expect(r.chapters?.map((c) => c.title)).toEqual([
			"Outline One",
			"Outline Nested",
			"Outline Three",
		]);
		expect(r.title).toBe("Paper");
		expect(r.fileFormat).toBe("pdf");
		expect(r.pageLeads).toEqual(["Opening words.", "Middle words.", "Closing words."]);
	});

	it("keeps a PDF without text as a page book of its pages, with no words", async () => {
		const loadPdfjs = async () => stubPdf([{ lines: [] }, { lines: [""] }], []);
		const book = await pdfFormatParser.parse(
			{ kind: "bytes", bytes: bytesOf("%PDF-1.4"), fileName: "scan.pdf" },
			undefined,
			{ loadPdfjs, bookFormat: {} },
		);
		expect(book).toMatchObject({ content: "", fileFormat: "pdf", pageCount: 2, chapters: null });
		expect(book.markup).toBeUndefined();
		expect(book.original?.extension).toBe("pdf");
		expect(book.importReport).toBeDefined();
	});
});

describe("book-format limits", () => {
	it("reads hostile Markdown in linear time", async () => {
		const spaces = " ".repeat(200_000);
		const hostile = [
			`a|b\n-${spaces}x`,
			`a${spaces}b\nc`,
			"[".repeat(200_000),
			"*a ".repeat(70_000),
			"`".repeat(1000).split("").join("x ").repeat(50),
		];
		const started = Date.now();
		for (const text of hostile) await parseWith(mdFormatParser, "x.md", text);
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("still reads a table's delimiter row with spaces around its pipes", async () => {
		const r = await parseWith(mdFormatParser, "t.md", "| a | b |\n| --- | :-: |\n| 1 | 2 |");
		expect(r.content).not.toContain("---");
	});

	it("stops an HTML file's convert midway once the time limit passes", async () => {
		let calls = 0;
		const now = () => (calls++ > 4 ? MAX_IMPORT_MS * 2 : 0);
		const html = `<html><body>${"<p>Line.</p>".repeat(50)}</body></html>`;
		await expect(
			htmlFormatParser.parse(
				{ kind: "bytes", bytes: bytesOf(html), fileName: "x.html" },
				undefined,
				{
					bookFormat: { now },
				},
			),
		).rejects.toThrow("IMPORT_TIMEOUT");
		expect(calls).toBeLessThan(50);
	});

	// A spread push of the blocks overflows the stack from about 128k paragraphs (Node 22);
	// 160k keeps a margin. An input that large outlasts the 5 s default under gate load.
	it("imports a text of more paragraphs than one call's arguments can hold", async () => {
		const text = Array.from({ length: 160_000 }, (_, i) => `P${i}.`).join("\n\n");
		const r = await txtFormatParser.parse({
			kind: "bytes",
			bytes: bytesOf(text),
			fileName: "x.txt",
		});
		expect(r.content).toContain("P159999.");
	}, 30_000);

	it("ignores selectors that match by walking a subtree", async () => {
		const html =
			"<html><head><style>p:has(b) { font-style: italic }</style></head><body><p>A <b>b</b> c.</p></body></html>";
		const r = await parseWith(htmlFormatParser, "x.html", html);
		expect(marksAt(r.markup as BookMarkup, at(r, "A").start)).not.toContain("em");
	});

	it("refuses a text file past the size limit before reading it", async () => {
		await expect(
			txtFormatParser.parse({
				kind: "bytes",
				bytes: new ArrayBuffer(MAX_TEXT_ENTRY_BYTES + 1),
				fileName: "big.txt",
			}),
		).rejects.toThrow("IMPORT_TOO_LARGE");
	});
});

describe("parser choice", () => {
	it.each([
		["a.txt", "txt-format"],
		["a.md", "md-format"],
		["a.html", "html-format"],
		["a.pdf", "pdf-format"],
	])("picks the book-format parser for %s only when asked", async (fileName, id) => {
		const input = { kind: "bytes" as const, bytes: bytesOf("Hello."), fileName };
		expect((await pickParser(input, { bookFormat: {} })).id).toBe(id);
		expect((await pickParser(input)).id).not.toBe(id);
	});
});
