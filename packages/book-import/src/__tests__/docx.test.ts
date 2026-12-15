// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { type Block, checkBookMarkup } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { probeDocx } from "../parsers/docx";
import { loadOriginalImages } from "../parsers/original-images";
import { pickParser } from "../parsers/registry";
import { probeBookMetadata } from "../probe";
import { buildCbz, type CbzFixtureEntry } from "../test-fixtures/build-cbz";
import type { BookPayload, PrepareImage } from "../types";
import { DOCX_MIME_TYPE } from "../utils/file-format";

const PNG_1x1 = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);

const keepImage: PrepareImage = async (blob) => ({ blob, width: 1, height: 1 }) as never;

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Kapitel"><w:name w:val="Kapitel"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="MyChapter"><w:name w:val="My Chapter"/><w:basedOn w:val="Kapitel"/></w:style>
<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl>
</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const FOOTNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes ${W}>
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:id="1"><w:p><w:r><w:t>The footnote text.</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

const ENDNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:endnotes ${W}><w:endnote w:id="2"><w:p><w:r><w:t>The endnote text.</w:t></w:r></w:p></w:endnote></w:endnotes>`;

const CORE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>The Word Book</dc:title><dc:creator>Ada Writer</dc:creator><dc:language>en-GB</dc:language>
</cp:coreProperties>`;

const p = (text: string, style?: string, extra = "") =>
	`<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const li = (text: string, numId: number, ilvl = 0) =>
	p(text, undefined, `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);

const PICTURE = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="Picture 1" descr="A tiny dot"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

const BODY = [
	p("The Word Book", "Title"),
	p("Chapter One", "Heading1"),
	`<w:p><w:r><w:t xml:space="preserve">It was </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>July</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>hot</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:t>.</w:t></w:r><w:r><w:endnoteReference w:id="2"/></w:r></w:p>`,
	li("Apples", 1),
	li("First step", 1, 1),
	li("Second step", 1, 1),
	li("Pears", 1),
	li("Third", 2),
	li("Fourth", 2),
	PICTURE,
	p("A Section", "MyChapter"),
	`<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>a link</w:t></w:r></w:hyperlink></w:p>`,
	`<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Cell line one</w:t></w:r></w:p><w:p><w:r><w:t>Cell line two</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
	`<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r><w:ins w:id="5" w:author="x"><w:r><w:t>inserted</w:t></w:r></w:ins><w:del w:id="6" w:author="x"><w:r><w:delText>deleted words</w:delText></w:r></w:del></w:p>`,
	`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Commented text</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
	`<w:p><w:r><w:t xml:space="preserve">Before box </w:t></w:r><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:drawing><wps:txbx xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:txbxContent>${p("Text box words")}</w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox xmlns:v="urn:schemas-microsoft-com:vml"><w:txbxContent>${p("Fallback box words")}</w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>after box</w:t></w:r></w:p>`,
	`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>MACROBUTTON Run</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
	"<w:sectPr/>",
].join("\n");

const doc = (body: string) =>
	`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W} ${R}><w:body>${body}</w:body></w:document>`;

const rels = (items: [string, string, string, string?][]) =>
	`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PKG_REL}">${items
		.map(
			([id, type, target, mode]) =>
				`<Relationship Id="${id}" Type="${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ""}/>`,
		)
		.join("")}</Relationships>`;

const enc = (text: string) => new TextEncoder().encode(text);

type DocxParts = {
	body?: string;
	document?: string;
	extra?: CbzFixtureEntry[];
	core?: string | null;
};

async function docx({ body = BODY, document, extra = [], core = CORE }: DocxParts = {}) {
	const entries: CbzFixtureEntry[] = [
		{ name: "[Content_Types].xml", data: enc("<Types/>") },
		{
			name: "_rels/.rels",
			data: enc(
				rels([
					["rId1", `${REL}/officeDocument`, "word/document.xml"],
					["rId2", `${PKG_REL}/metadata/core-properties`, "docProps/core.xml"],
				]),
			),
		},
		{
			name: "word/_rels/document.xml.rels",
			data: enc(
				rels([
					["rIdS", `${REL}/styles`, "styles.xml"],
					["rIdN", `${REL}/numbering`, "numbering.xml"],
					["rIdF", `${REL}/footnotes`, "footnotes.xml"],
					["rIdE", `${REL}/endnotes`, "/word/endnotes.xml"],
					["rIdImg", `${REL}/image`, "media/image1.png"],
					["rIdLink", `${REL}/hyperlink`, "https://example.org/x", "External"],
					[
						"rIdMacro",
						"http://schemas.microsoft.com/office/2006/relationships/vbaProject",
						"vbaProject.bin",
					],
				]),
			),
		},
		{ name: "word/document.xml", data: enc(document ?? doc(body)), deflate: true },
		{ name: "word/styles.xml", data: enc(STYLES), deflate: true },
		{ name: "word/numbering.xml", data: enc(NUMBERING) },
		{ name: "word/footnotes.xml", data: enc(FOOTNOTES) },
		{ name: "word/endnotes.xml", data: enc(ENDNOTES) },
		{ name: "word/media/image1.png", data: PNG_1x1 },
		{ name: "word/vbaProject.bin", data: enc("Sub AutoOpen()\nEnd Sub") },
		...extra,
	];
	if (core !== null) entries.push({ name: "docProps/core.xml", data: enc(core) });
	return buildCbz({ entries });
}

async function parse(bytes: ArrayBuffer, fileName = "book.docx"): Promise<BookPayload> {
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

function ole(withEncryptedPackage: boolean): ArrayBuffer {
	const bytes = new Uint8Array(4096);
	bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
	const name = withEncryptedPackage ? "EncryptedPackage" : "WordDocument";
	for (let i = 0; i < name.length; i++) bytes[1024 + i * 2] = name.charCodeAt(i);
	return bytes.buffer;
}

describe("DOCX import", () => {
	it("is picked by name or MIME type and reads title, author, language and cover", async () => {
		const bytes = await docx();
		const r = await parse(bytes);
		expect(r).toMatchObject({
			title: "The Word Book",
			author: "Ada Writer",
			language: "en-GB",
			fileFormat: "docx",
		});
		expect(r.coverImage).toMatch(/^data:image\/png;base64,/);
		expect(r.original?.extension).toBe("docx");
		const input = { kind: "bytes" as const, bytes, fileName: "download", mimeType: DOCX_MIME_TYPE };
		expect((await pickParser(input, { bookFormat: {} })).id).toBe("docx-format");
	});

	it("splits chapters at the headings and keeps emphasis, notes, lists and the picture", async () => {
		const r = await parse(await docx());
		const markup = r.markup;
		if (!markup) throw new Error("no markup");
		expect(checkBookMarkup(markup, r.content).ok).toBe(true);
		expect(r.chapters?.map((c) => c.title)).toEqual(["Chapter One", "A Section"]);
		const marksOf = (word: string) => {
			const at = r.content.indexOf(word);
			return markup.marks.filter((m) => m.start <= at && m.end > at).map((m) => m.type);
		};
		expect(marksOf("July")).toContain("em");
		expect(marksOf("hot")).toContain("strong");
		expect(marksOf("a link")).toContain("link");
		const blocks = flat(markup.blocks);
		expect(blocks.filter((b) => b.kind === "footnote")).toHaveLength(2);
		expect(r.content).toContain("The footnote text.");
		expect(r.content).toContain("The endnote text.");
		expect(markup.marks.filter((m) => m.type === "footnoteRef")).toHaveLength(2);

		const lists = blocks.filter((b) => b.kind === "list");
		expect(
			lists.map((l) => (l.kind === "list" ? [!!l.ordered, l.startNumber ?? 1] : null)),
		).toEqual([
			[false, 1],
			[true, 1],
			[true, 3],
		]);
		expect(r.images?.map((i) => i.key)).toEqual(["word/media/image1.png"]);
		expect(markup.imageAnchors.map((a) => a.image)).toEqual(["word/media/image1.png"]);
	});

	it("reads a missing picture back from the original", async () => {
		const key = "word/media/image1.png";
		const images = await loadOriginalImages("docx", await docx(), [key], keepImage);
		expect(images?.map((i) => i.key)).toEqual([key]);
	});

	it("keeps tables as simple tables, accepts tracked changes and drops comments, boxes and fields", async () => {
		const r = await parse(await docx());
		const blocks = flat(r.markup?.blocks ?? []);
		const cells = blocks.filter((b) => b.kind === "tableCell");
		expect(cells).toHaveLength(3);
		expect(cells[0]).toMatchObject({ header: true });
		expect(cells[2]).toMatchObject({ colSpan: 2 });
		expect(r.content).toContain("Cell line one");
		expect(r.content).toContain("Cell line two");
		expect(r.content).toContain("Kept inserted");
		expect(r.content).not.toContain("deleted words");
		expect(r.content).toContain("Commented text");
		expect(r.content).not.toContain("box words");
		expect(r.content).toMatch(/Before box\s*after box/);
		expect(r.content).not.toContain("MACROBUTTON");
		expect(r.content).not.toContain("AutoOpen");
	});

	it("splits a document without headings at its page breaks", async () => {
		const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
		const body = [
			p("First part opens here"),
			p("more"),
			pageBreak,
			p("Second part opens here"),
		].join("");
		const r = await parse(await docx({ body, core: null }), "Notes 2024.docx");
		expect(r.title).toBe("Notes 2024");
		expect(r.author).toBeNull();
		expect(r.chapters?.map((c) => c.title)).toEqual([
			"First part opens here",
			"Second part opens here",
		]);
	});

	it("keeps a line break in a formatted run and leaves note numbers out of chapter titles", async () => {
		const body = [
			`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Intro</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`,
			"<w:p><w:r><w:t>line one</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:br/></w:r><w:r><w:t>line two</w:t></w:r></w:p>",
			p("Next", "Heading1"),
		].join("");
		const r = await parse(await docx({ body }));
		expect(r.content).not.toContain("line oneline two");
		expect(r.content).toMatch(/line one\s+line two/);
		expect(r.chapters?.map((c) => c.title)).toEqual(["Intro", "Next"]);
	});

	it("does not split at a continuous section break", async () => {
		const continuous =
			'<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>';
		const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
		const body = [p("One"), continuous, p("Still one"), pageBreak, p("Two")].join("");
		const r = await parse(await docx({ body, core: null }));
		expect(r.chapters?.map((c) => c.title)).toEqual(["One", "Two"]);
	});

	it("takes the title from a Title paragraph when the properties have none", async () => {
		const r = await parse(await docx({ core: null }));
		expect(r.title).toBe("The Word Book");
	});

	it("reads Word XML that deflates past the picture ratio", async () => {
		const row = `<w:tr>${"<w:tc><w:p/></w:tc>".repeat(8)}</w:tr>`;
		const body = `${p("Table book", "Heading1")}<w:tbl>${row.repeat(3000)}</w:tbl>${p("after")}`;
		const r = await parse(await docx({ body }));
		expect(r.content).toContain("after");
	}, 30_000);
});

describe("DOCX refusals", () => {
	it("says a password-protected document is one, and refuses an old .doc as damaged", async () => {
		expect(await codeOf(parse(ole(true)))).toBe("IMPORT_PASSWORD");
		expect(await codeOf(parse(ole(false)))).toBe("IMPORT_DAMAGED");
	});

	it("refuses a cut-off file or a zip without a document", async () => {
		const bytes = await docx();
		expect(await codeOf(parse(bytes.slice(0, bytes.byteLength / 2)))).toBe("IMPORT_DAMAGED");
		const empty = await buildCbz({ entries: [{ name: "a.txt", data: enc("x") }] });
		expect(await codeOf(parse(empty))).toBe("IMPORT_DAMAGED");
		expect(await codeOf(parse(enc("not a zip").buffer as ArrayBuffer))).toBe("IMPORT_DAMAGED");
	});

	it("refuses entity declarations and very deep nesting", async () => {
		const bomb = doc(p("x")).replace(
			"<w:document",
			'<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><w:document',
		);
		expect(await codeOf(parse(await docx({ document: bomb })))).toBe("IMPORT_UNSAFE_XML");
		const deep = `${"<w:sdt><w:sdtContent>".repeat(5000)}${p("x")}${"</w:sdtContent></w:sdt>".repeat(5000)}`;
		expect(await codeOf(parse(await docx({ body: deep })))).toBe("IMPORT_TOO_DEEP");
	});

	it("refuses a zip bomb before inflating it", async () => {
		const bomb = await buildCbz({
			entries: [
				{
					name: "_rels/.rels",
					data: enc(rels([["rId1", `${REL}/officeDocument`, "word/document.xml"]])),
				},
				{ name: "word/document.xml", data: enc(doc(p("x"))), deflate: true, declaredSize: 2 ** 31 },
			],
		});
		expect(await codeOf(parse(bomb))).toBe("IMPORT_TOO_LARGE");
	});
});

describe("DOCX probe", () => {
	it("reads title, author and cover without the text", async () => {
		const probe = await probeDocx(await docx(), "book.docx");
		expect(probe).toMatchObject({ title: "The Word Book", author: "Ada Writer" });
		expect(probe.coverImage).toMatch(/^data:image\/png/);
	});

	it("shows in a folder scan by its extension", async () => {
		const probe = await probeBookMetadata(
			{ kind: "bytes", bytes: await docx(), fileName: "b.docx" },
			{},
		);
		expect(probe).toMatchObject({ format: "docx", title: "The Word Book", author: "Ada Writer" });
	});
});
