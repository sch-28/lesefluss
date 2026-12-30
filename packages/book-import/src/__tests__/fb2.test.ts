// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { type Block, checkBookMarkup } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { fb2FormatParser, probeFb2 } from "../parsers/fb2";
import { loadOriginalImages } from "../parsers/original-images";
import { pickParser } from "../parsers/registry";
import { zipFormatParser } from "../parsers/zip-format";
import { buildCbz } from "../test-fixtures/build-cbz";
import type { BookPayload, PrepareImage } from "../types";

const PNG_1x1 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const keepImage: PrepareImage = async (blob) => ({ blob, width: 1, height: 1 }) as never;

function fb2(body: string, { head = "", binaries = "", encoding = "utf-8" } = {}): string {
	return `<?xml version="1.0" encoding="${encoding}"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info>
<author><first-name>Lev</first-name><last-name>Tolstoy</last-name></author>
<book-title>War and Peace</book-title>
<lang>ru</lang>
<sequence name="Epics" number="2"/>
<coverpage><image l:href="#cover.png"/></coverpage>
${head}
</title-info></description>
${body}
${binaries}
</FictionBook>`;
}

const BOOK = fb2(
	`<body>
<title><p>War and Peace</p></title>
<epigraph><p>Well, Prince.</p><text-author>Anna</text-author></epigraph>
<section id="ch1"><title><p>Chapter One</p><p>The Salon</p></title>
<p>It was <emphasis>July</emphasis> and <strong>hot</strong><a l:href="#n1" type="note">[1]</a>.</p>
<image l:href="#pic.png"/>
<poem><stanza><v>First verse line</v><v>Second verse line</v></stanza></poem>
<section><title><p>Part A</p></title><p>Nested text.</p></section>
</section>
<section><title><p>Chapter Two</p></title><cite><p>A quoted line.</p></cite><empty-line/><p>End.</p></section>
</body>
<body name="notes"><section id="n1"><title><p>1</p></title><p>The note text.</p></section></body>`,
	{
		binaries: `<binary id="cover.png" content-type="image/png">${PNG_1x1}</binary>
<binary id="pic.png" content-type="image/png">${PNG_1x1}</binary>`,
	},
);

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

async function parse(bytes: ArrayBuffer, fileName = "book.fb2"): Promise<BookPayload> {
	const input = { kind: "bytes" as const, bytes, fileName };
	const parser = await pickParser(input, { bookFormat: {} });
	return parser.parse(input, undefined, { bookFormat: {}, prepareImage: keepImage });
}

function flat(blocks: Block[]): Block[] {
	return blocks.flatMap((b) => [b, ...flat(b.children ?? [])]);
}

async function codeOf(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (err) {
		return (err as Error).message;
	}
	return "resolved";
}

function windows1251(text: string): ArrayBuffer {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c < 0x80) out[i] = c;
		else if (c >= 0x410 && c <= 0x44f) out[i] = c - 0x410 + 0xc0;
		else throw new Error(`no cp1251 byte for ${text[i]}`);
	}
	return out.buffer;
}

describe("FB2 import", () => {
	it("reads the description: title, author, language, series and cover", async () => {
		const r = await parse(bytesOf(BOOK));
		expect(r).toMatchObject({
			title: "War and Peace",
			author: "Lev Tolstoy",
			language: "ru",
			seriesName: "Epics",
			seriesIndex: 2,
			fileFormat: "fb2",
		});
		expect(r.coverImage).toMatch(/^data:image\/png;base64,/);
		expect(r.original?.extension).toBe("fb2");
	});

	it("keeps the annotation as the book's description (LESE-432.11)", async () => {
		const book = fb2("<body><section><p>Text.</p></section></body>", {
			head: "<annotation><p>Five  families.</p><p>One <emphasis>war</emphasis>.</p></annotation>",
		});
		expect((await parse(bytesOf(book))).description).toBe("Five families.\nOne war.");
		expect((await parse(bytesOf(BOOK))).description).toBeNull();
	});

	it("makes sections chapters with headings, keeps emphasis, poems, epigraphs and quotes", async () => {
		const r = await parse(bytesOf(BOOK));
		const markup = r.markup;
		if (!markup) throw new Error("no markup");
		expect(checkBookMarkup(markup, r.content).ok).toBe(true);
		expect(r.chapters?.map((c) => c.title)).toEqual(
			expect.arrayContaining(["Chapter One The Salon", "Part A", "Chapter Two"]),
		);
		expect(markup.headings.length).toBeGreaterThanOrEqual(3);
		const marksOf = (word: string) => {
			const at = r.content.indexOf(word);
			return markup.marks.filter((m) => m.start <= at && m.end > at).map((m) => m.type);
		};
		expect(marksOf("July")).toContain("em");
		expect(marksOf("hot")).toContain("strong");
		const kinds = flat(markup.blocks).map((b) => b.kind);
		expect(kinds).toEqual(expect.arrayContaining(["verseGroup", "verseLine", "epigraph", "quote"]));
		expect(r.content).toContain("First verse line");
	});

	it("turns the notes body into footnotes the text links to", async () => {
		const r = await parse(bytesOf(BOOK));
		const blocks = flat(r.markup?.blocks ?? []);
		const note = blocks.find((b) => b.kind === "footnote");
		expect(note).toBeTruthy();
		expect(r.content).toContain("The note text.");
		expect(r.markup?.marks.some((m) => m.type === "footnoteRef")).toBe(true);
	});

	it("keeps the embedded picture as a book image", async () => {
		const r = await parse(bytesOf(BOOK));
		expect(r.images?.map((i) => i.key)).toEqual(["pic.png"]);
		expect(r.markup?.imageAnchors.map((a) => a.image)).toEqual(["pic.png"]);
	});

	it("reads a missing picture back from the original, plain or zipped", async () => {
		const bytes = bytesOf(BOOK);
		const zipped = await buildCbz({ entries: [{ name: "book.fb2", data: new Uint8Array(bytes) }] });
		for (const original of [bytes, zipped]) {
			const images = await loadOriginalImages("fb2", original, ["pic.png"], keepImage);
			expect(images?.map((i) => i.key)).toEqual(["pic.png"]);
		}
	});

	it("decodes an FB2 in windows-1251", async () => {
		const text = fb2(
			"<body><section><title><p>Глава</p></title><p>Привет мир</p></section></body>",
			{
				encoding: "windows-1251",
			},
		).replace("War and Peace", "Война");
		const r = await parse(windows1251(text));
		expect(r.title).toBe("Война");
		expect(r.content).toContain("Привет мир");
	});

	it("reads a zipped FB2 (.fbz and a plain .fb2.zip) and keeps the zip as its original", async () => {
		const zipped = await buildCbz({
			entries: [{ name: "book.fb2", data: new TextEncoder().encode(BOOK), deflate: true }],
		});
		for (const name of ["book.fbz", "book.fb2.zip", "Book From Catalog.cbz"]) {
			const r = await parse(zipped, name);
			expect(r.title, name).toBe("War and Peace");
			expect(r.original?.extension, name).toBe("fbz");
		}
		const cutOff = zipped.slice(0, zipped.byteLength / 2);
		expect(await codeOf(parse(cutOff, "book.fb2.zip"))).toBe("IMPORT_DAMAGED");
		expect(await codeOf(parse(cutOff, "book.fbz"))).toBe("IMPORT_DAMAGED");
	});

	it("still refuses any other zip, and keeps a .cbz without an FB2 a comic", async () => {
		const photos = await buildCbz({
			entries: [{ name: "a.png", data: Uint8Array.from(atob(PNG_1x1), (c) => c.charCodeAt(0)) }],
		});
		expect(await codeOf(parse(photos, "photos.zip"))).toBe("ZIP_NOT_COMIC");
		const twoBooks = await buildCbz({
			entries: [
				{ name: "a.fb2", data: new TextEncoder().encode(BOOK) },
				{ name: "b.fb2", data: new TextEncoder().encode(BOOK) },
			],
		});
		expect(await codeOf(parse(twoBooks, "two.fb2.zip"))).toBe("ZIP_NOT_COMIC");
		expect(await codeOf(parse(twoBooks, "two.fbz"))).toBe("IMPORT_DAMAGED");
		const comic = await zipFormatParser.parse(
			{ kind: "bytes", bytes: photos, fileName: "comic.cbz" },
			undefined,
			{ bookFormat: {} },
		);
		expect(comic.fileFormat).toBe("cbz");
	});
});

describe("FB2 refusals", () => {
	it("refuses entity declarations before parsing", async () => {
		const bomb = BOOK.replace(
			"<FictionBook",
			'<!DOCTYPE FictionBook [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><FictionBook',
		);
		expect(await codeOf(parse(bytesOf(bomb)))).toBe("IMPORT_UNSAFE_XML");
	});

	it("refuses very deep nesting", async () => {
		const deep = fb2(
			`<body>${"<section>".repeat(10_000)}<p>x</p>${"</section>".repeat(10_000)}</body>`,
		);
		expect(await codeOf(parse(bytesOf(deep)))).toBe("IMPORT_TOO_DEEP");
	});

	it("refuses a file cut off midway, or one that is no FictionBook", async () => {
		expect(await codeOf(parse(bytesOf(BOOK.slice(0, BOOK.length / 2))))).toBe("IMPORT_DAMAGED");
		expect(await codeOf(parse(bytesOf("<html><body>hi</body></html>")))).toBe("IMPORT_DAMAGED");
		expect(await codeOf(parse(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]).buffer, "x.fbz"))).toBe(
			"IMPORT_DAMAGED",
		);
	});

	it("refuses a book with a huge embedded image", async () => {
		const huge = fb2("<body><section><p>x</p></section></body>", {
			binaries: `<binary id="big" content-type="image/png">${"A".repeat(22 * 1024 * 1024)}</binary>`,
		});
		expect(await codeOf(parse(bytesOf(huge)))).toBe("IMPORT_IMAGE_TOO_LARGE");
	});
});

describe("FB2 probe", () => {
	it("gives title, author and cover without reading the text", async () => {
		const probe = await probeFb2(bytesOf(BOOK), "book.fb2");
		expect(probe.title).toBe("War and Peace");
		expect(probe.author).toBe("Lev Tolstoy");
		expect(probe.coverImage).toMatch(/^data:image\/png/);
	});

	it("is the parser for .fb2 and .fbz files and FB2 MIME types", () => {
		for (const fileName of ["a.fb2", "a.FBZ"]) {
			expect(fb2FormatParser.canParse({ kind: "bytes", bytes: new ArrayBuffer(0), fileName })).toBe(
				true,
			);
		}
		expect(
			fb2FormatParser.canParse({
				kind: "bytes",
				bytes: new ArrayBuffer(0),
				fileName: "download",
				mimeType: "application/x-fictionbook+xml",
			}),
		).toBe(true);
	});
});
