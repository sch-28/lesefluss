// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { checkBookMarkup } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { HuffCdic, TextSink } from "../parsers/mobi/decompress";
import { readIndex } from "../parsers/mobi/indx";
import { kf8Html, mobi6Html } from "../parsers/mobi/markup";
import { probeMobi } from "../parsers/mobi/parser";
import { readBookHeader } from "../parsers/mobi/records";
import { loadOriginalImages } from "../parsers/original-images";
import { pickParser } from "../parsers/registry";
import { probeBookMetadata } from "../probe";
import {
	type Compression,
	exthString,
	exthU32,
	fdstRecord,
	huffRecords,
	indexRecords,
	palmDb,
	record0,
	textRecords,
} from "../test-fixtures/build-mobi";
import type { BookPayload, PrepareImage } from "../types";

const PNG_1x1 = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);
const keepImage: PrepareImage = async (blob) => ({ blob, width: 1, height: 1 }) as never;
const enc = new TextEncoder();

const META: [number, Uint8Array][] = [
	[100, exthString("Ada Writer")],
	[100, exthString("Bo Second")],
	[503, exthString("The Kindle Book")],
	[524, exthString("en")],
	[201, exthU32(0)],
];

const pad = (n: number, radix: number) => n.toString(radix).toUpperCase().padStart(10, "0");

const ONE_BODY = (link: string, img: string, warm: string) =>
	`<h1>Chapter One</h1><p>It was ${warm} in July. See <a ${link}>the note</a>.</p><p><img ${img}/></p>`;
const TWO_BODY = "<h1>Chapter Two</h1><p>Second part <b>bold</b>.</p><p>Note text café.</p>";

function oldHtml(body?: string): Uint8Array {
	const make = (at: number) =>
		`<html><head><guide><reference type="text" title="Start" filepos=0000000000 /></guide></head><body>${
			body ??
			`${ONE_BODY(`filepos=${pad(at, 10)}`, 'recindex="00001"', "<i>warm</i>")}<mbp:pagebreak/>${TWO_BODY}`
		}</body></html>`;
	const draft = make(0);
	return enc.encode(make(draft.indexOf("<p>Note text")));
}

function mobi6Records(
	compression: Compression,
	text = oldHtml(),
	extra: Partial<Parameters<typeof record0>[0]> = {},
) {
	const texts = compression === "huff" ? textRecords(text, "none") : textRecords(text, compression);
	const huff = compression === "huff" ? huffRecords() : [];
	const firstResource = 1 + texts.length + huff.length;
	return [
		record0({
			compression,
			textLength: text.length,
			textRecords: texts.length,
			version: 6,
			firstResource,
			huffRecord: compression === "huff" ? 1 + texts.length : undefined,
			exth: META,
			...extra,
		}),
		...texts,
		...huff,
		PNG_1x1,
	];
}

const SKELETON =
	'<html><head><link rel="stylesheet" type="text/css" href="kindle:flow:0001?mime=text/css"/></head><body><div></div></body></html>';
const CSS = ".it { font-style: italic }";

/**
 * The same book as KF8: two skeletons with one fragment each, a CSS flow and
 * an NCX, records counted from `base`. The KF8 header's first resource counts like calibre writes it: past the
 * text, whether or not the part holds the images (a combined file keeps them
 * in its old part only).
 */
function kf8Part(base: number, withImage: boolean, encryption = 0): Uint8Array[] {
	const frag1 = TWO_BODY;
	const noteOff = frag1.indexOf("<p>Note text");
	const frag0 = ONE_BODY(
		`href="kindle:pos:fid:0001:off:${pad(noteOff, 32)}"`,
		'src="kindle:embed:0001?mime=image/png"',
		'<span class="it">warm</span>',
	);
	const insert = SKELETON.indexOf("</div>");
	const bytes = (s: string) => enc.encode(s).length;
	const skel0 = 0;
	const skel1 = bytes(SKELETON) + bytes(frag0);
	const flow0 = SKELETON + frag0 + SKELETON + frag1;
	const text = enc.encode(flow0 + CSS);
	const flow0Bytes = bytes(flow0);
	const texts = textRecords(text, "palmdoc");
	const resource = withImage ? [PNG_1x1] : [];
	let next = 1 + texts.length + resource.length;
	const fdstAt = next++;
	const skel = indexRecords(
		[
			[1, 1],
			[6, 2],
		],
		[
			{
				name: "SKEL0000000",
				tags: new Map([
					[1, [1]],
					[6, [skel0, bytes(SKELETON)]],
				]),
			},
			{
				name: "SKEL0000001",
				tags: new Map([
					[1, [1]],
					[6, [skel1, bytes(SKELETON)]],
				]),
			},
		],
	);
	const skelAt = next;
	next += skel.records.length;
	const fragStrings = ["P-//*[@aid='0']", "P-//*[@aid='1']"];
	const frag = indexRecords(
		[
			[2, 1],
			[3, 1],
			[4, 1],
			[6, 2],
		],
		[
			{
				name: String(skel0 + insert).padStart(10, "0"),
				tags: new Map([
					[2, [0]],
					[3, [0]],
					[4, [0]],
					[6, [0, bytes(frag0)]],
				]),
			},
			{
				name: String(skel1 + insert).padStart(10, "0"),
				tags: new Map([
					[2, [1]],
					[3, [1]],
					[4, [1]],
					[6, [0, bytes(frag1)]],
				]),
			},
		],
		fragStrings,
	);
	const fixFrag = indexRecords(
		[
			[2, 1],
			[3, 1],
			[4, 1],
			[6, 2],
		],
		[
			{
				name: String(skel0 + insert).padStart(10, "0"),
				tags: new Map([
					[2, [frag.cncxOffsets[0]]],
					[3, [0]],
					[4, [0]],
					[6, [0, bytes(frag0)]],
				]),
			},
			{
				name: String(skel1 + insert).padStart(10, "0"),
				tags: new Map([
					[2, [frag.cncxOffsets[1]]],
					[3, [1]],
					[4, [1]],
					[6, [0, bytes(frag1)]],
				]),
			},
		],
		fragStrings,
	);
	const fragAt = next;
	next += fixFrag.records.length;
	const labels = indexRecords([[3, 1]], [], ["Chapter One", "Chapter Two"]).cncxOffsets;
	const ncx = indexRecords(
		[
			[1, 1],
			[3, 1],
			[4, 1],
			[6, 2],
		],
		[
			{
				name: "0",
				tags: new Map([
					[1, [0]],
					[3, [labels[0]]],
					[4, [0]],
					[6, [0, 0]],
				]),
			},
			{
				name: "1",
				tags: new Map([
					[1, [0]],
					[3, [labels[1]]],
					[4, [0]],
					[6, [1, 0]],
				]),
			},
		],
		["Chapter One", "Chapter Two"],
	);
	const ncxAt = next;
	const rec0 = record0({
		compression: "palmdoc",
		textLength: text.length,
		textRecords: texts.length,
		version: 8,
		encryption,
		firstResource: 1 + texts.length,
		fdst: fdstAt,
		skel: skelAt,
		frag: fragAt,
		ncx: ncxAt,
		exth: base === 0 ? META : [],
	});
	return [
		rec0,
		...texts,
		...resource,
		fdstRecord([
			[0, flow0Bytes],
			[flow0Bytes, flow0Bytes + bytes(CSS)],
		]),
		...skel.records,
		...fixFrag.records,
		...ncx.records,
	];
}

function kf8Only(): ArrayBuffer {
	return palmDb(kf8Part(0, true));
}

function combined(kf8Encryption = 0): ArrayBuffer {
	const old = mobi6Records("palmdoc");
	const boundary = old.length + 1;
	old[0] = record0({
		compression: "palmdoc",
		textLength: oldHtml().length,
		textRecords: old.length - 2,
		version: 6,
		firstResource: old.length - 1,
		exth: [...META, [121, exthU32(boundary)]],
	});
	return palmDb([...old, enc.encode("BOUNDARY"), ...kf8Part(boundary, false, kf8Encryption)]);
}

async function parse(
	bytes: ArrayBuffer,
	fileName = "book.mobi",
	mimeType?: string,
): Promise<BookPayload> {
	const input = { kind: "bytes" as const, bytes, fileName, mimeType };
	const parser = await pickParser(input, { bookFormat: {} });
	return parser.parse(input, undefined, { bookFormat: {}, prepareImage: keepImage });
}

async function codeOf(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (err) {
		return (err as Error).message;
	}
	return "resolved";
}

function marksAt(r: BookPayload, word: string): string[] {
	const at = r.content.indexOf(word);
	return (r.markup?.marks ?? []).filter((m) => m.start <= at && m.end > at).map((m) => m.type);
}

function linkTarget(r: BookPayload): number {
	const mark = r.markup?.marks.find((m) => m.type === "internalLink");
	return mark?.type === "internalLink" ? mark.target : -1;
}

describe("MOBI import", () => {
	it("reads an old MOBI with its metadata, cover, chapters, emphasis, link and picture", async () => {
		const r = await parse(palmDb(mobi6Records("palmdoc")));
		expect(r).toMatchObject({
			title: "The Kindle Book",
			author: "Ada Writer, Bo Second",
			language: "en",
			fileFormat: "mobi",
		});
		expect(r.original?.extension).toBe("mobi");
		expect(r.coverImage).toMatch(/^data:image\/png;base64,/);
		const markup = r.markup;
		if (!markup) throw new Error("no markup");
		expect(checkBookMarkup(markup, r.content).ok).toBe(true);
		expect(r.chapters?.map((c) => c.title)).toEqual(["Chapter One", "Chapter Two"]);
		expect(marksAt(r, "warm")).toContain("em");
		expect(marksAt(r, "bold")).toContain("strong");
		expect(marksAt(r, "the note")).toContain("internalLink");
		expect(r.content).toContain("Note text café.");
		expect(r.content).not.toContain("Start");
		expect(r.images).toHaveLength(1);
		expect(r.imageAnchors).toHaveLength(1);
		expect(r.content.slice(linkTarget(r))).toMatch(/^Note text/);
	});

	it("reads a missing picture back from the original, old layout and KF8", async () => {
		for (const bytes of [palmDb(mobi6Records("palmdoc")), kf8Only()]) {
			const keys = (await parse(bytes)).images?.map((i) => i.key) ?? [];
			expect(keys).toHaveLength(1);
			const images = await loadOriginalImages("mobi", bytes, keys, keepImage);
			expect(images?.map((i) => i.key)).toEqual(keys);
		}
	});

	it("gives the same text uncompressed, PalmDOC and HUFF/CDIC compressed", async () => {
		const [none, palmdoc, huff] = await Promise.all(
			(["none", "palmdoc", "huff"] as const).map(
				async (c) => (await parse(palmDb(mobi6Records(c)))).content,
			),
		);
		expect(palmdoc).toBe(none);
		expect(huff).toBe(none);
	});

	it("reads AZW3 (KF8) and combined files to the same text as the old layout", async () => {
		const old = await parse(palmDb(mobi6Records("palmdoc")));
		const kf8 = await parse(kf8Only(), "book.azw3");
		const joint = await parse(combined(), "book.azw");
		expect(kf8.content).toBe(old.content);
		expect(joint.content).toBe(old.content);
		for (const r of [kf8, joint]) {
			expect(r.title).toBe("The Kindle Book");
			expect(r.chapters?.map((c) => c.title)).toEqual(["Chapter One", "Chapter Two"]);
			expect(marksAt(r, "warm")).toContain("em");
			expect(marksAt(r, "the note")).toContain("internalLink");
			expect(r.images).toHaveLength(1);
			expect(r.content.slice(linkTarget(r))).toMatch(/^Note text/);
		}
		expect(kf8.original?.extension).toBe("azw3");
		expect(joint.original?.extension).toBe("azw");
		expect(kf8.coverImage).toMatch(/^data:image\/png/);
	});

	it("is picked by every Kindle extension and by MIME type", async () => {
		for (const name of ["a.mobi", "a.AZW3", "a.azw", "a.prc"]) {
			const input = { kind: "bytes" as const, bytes: new ArrayBuffer(0), fileName: name };
			expect((await pickParser(input, { bookFormat: {} })).id).toBe("mobi-format");
		}
		const r = await parse(kf8Only(), "download", "application/vnd.amazon.mobi8-ebook");
		expect(r.fileFormat).toBe("mobi");
	});

	it("names chapters by the page breaks when the book has no headings", async () => {
		const body =
			"<p>First part opens here</p><p>more</p><mbp:pagebreak/><p>Second part opens here</p>";
		const r = await parse(palmDb(mobi6Records("none", oldHtml(body))));
		expect(r.chapters?.map((c) => c.title)).toEqual([
			"First part opens here",
			"Second part opens here",
		]);
	});

	it("reads a plain PalmDOC .prc as text", async () => {
		const text = enc.encode("Line one of the doc\n\nLine two <not a tag>\n");
		const rec = record0({
			compression: "palmdoc",
			textLength: text.length,
			textRecords: 1,
			version: 0,
		});
		rec.fill(0, 16);
		const plain = textRecords(text, "palmdoc", 4096).map((r) => r.subarray(0, r.length - 4));
		const r = await parse(palmDb([rec.subarray(0, 16), ...plain], "TEXtREAd"), "Old Doc.prc");
		expect(r.title).toBe("Old Doc");
		expect(r.content).toContain("Line two <not a tag>");
	});
});

describe("MOBI refusals", () => {
	it("refuses DRM in the old or the KF8 part", async () => {
		expect(await codeOf(parse(palmDb(mobi6Records("palmdoc", oldHtml(), { encryption: 2 }))))).toBe(
			"IMPORT_DRM",
		);
		expect(await codeOf(parse(combined(2), "book.azw3"))).toBe("IMPORT_DRM");
	});

	it("recognises KFX by name and by content", async () => {
		expect(await codeOf(parse(enc.encode("anything").buffer as ArrayBuffer, "Book.KFX"))).toBe(
			"IMPORT_KFX",
		);
		const cont = enc.encode("CONT\x02\x00\x00\x00 rest of a kfx container").buffer as ArrayBuffer;
		expect(await codeOf(parse(cont, "book.azw"))).toBe("IMPORT_KFX");
		const drmion = Uint8Array.from([0xea, ...enc.encode("DRMION"), 0xee, 0, 0, 0]).buffer;
		expect(await codeOf(parse(drmion, "book.azw3"))).toBe("IMPORT_KFX");
	});

	it("refuses a cut-off, garbage or empty file as damaged", async () => {
		const whole = new Uint8Array(kf8Only());
		expect(await codeOf(parse(whole.slice(0, whole.length / 2).buffer, "b.azw3"))).toBe(
			"IMPORT_DAMAGED",
		);
		expect(await codeOf(parse(whole.slice(0, 200).buffer, "b.azw3"))).toBe("IMPORT_DAMAGED");
		const garbage = new Uint8Array(4096).map((_, i) => (i * 7919) & 0xff);
		expect(await codeOf(parse(garbage.buffer, "b.mobi"))).toBe("IMPORT_DAMAGED");
		expect(await codeOf(parse(new ArrayBuffer(0), "b.mobi"))).toBe("IMPORT_DAMAGED");
	});

	it("refuses a HUFF dictionary whose phrase refers to itself", async () => {
		const records = mobi6Records("huff");
		const huffAt = records.length - 3;
		[records[huffAt], records[huffAt + 1]] = huffRecords(
			new Map([[0x3c, Uint8Array.from([0x3c])]]),
		);
		expect(await codeOf(parse(palmDb(records)))).toBe("IMPORT_DAMAGED");
	});

	it("stops a HUFF dictionary that expands past the limit", async () => {
		const phrases = new Map<number, Uint8Array>();
		for (let b = 0x80; b < 0xa0; b++) phrases.set(b, Uint8Array.from(Array(64).fill(b - 1)));
		const records = mobi6Records("huff", Uint8Array.from([0x9f]));
		const huffAt = records.length - 3;
		[records[huffAt], records[huffAt + 1]] = huffRecords(phrases);
		expect(await codeOf(parse(palmDb(records)))).toBe("IMPORT_TOO_LARGE");
	});

	it("rebuilds text full of link targets and unclosed tags in linear time", () => {
		const links = Array.from({ length: 150_000 }, (_, i) => `filepos=${i * 7} `).join("");
		const text = enc.encode(
			`${links}${"<a<guide<body<mbp:x".repeat(60_000)}${"<guidex".repeat(500_000)}>`,
		);
		const header = readBookHeader(
			record0({ compression: "none", textLength: 0, textRecords: 0, version: 6 }),
		);
		const { html } = mobi6Html(text, [], header, false);
		expect(html).toContain('<a id="filepos7"></a>');
	});

	it("refuses KF8 skeletons that re-read the flow past the text limit", () => {
		const flow = enc.encode(`<html><body>${"x".repeat(256 * 1024)}</body></html>`);
		const skel = indexRecords(
			[
				[1, 1],
				[6, 2],
			],
			Array.from({ length: 200 }, (_, i) => ({
				name: `SKEL${String(i).padStart(7, "0")}`,
				tags: new Map([
					[1, [0]],
					[6, [0, flow.length]],
				]),
			})),
		);
		const header = readBookHeader(
			record0({ compression: "none", textLength: 0, textRecords: 0, version: 8, skel: 0 }),
		);
		expect(() => kf8Html(flow, skel.records, 0, header, 0)).toThrow("IMPORT_TOO_LARGE");
	});

	it("inlines a stylesheet flow once and counts the CSS against the text limit", () => {
		const kf8 = (body: string, flowCount: number, flowEnd: (text: Uint8Array) => number) => {
			const text = enc.encode(body);
			const skel = indexRecords(
				[
					[1, 1],
					[6, 2],
				],
				[
					{
						name: "SKEL0000000",
						tags: new Map([
							[1, [0]],
							[6, [0, text.length]],
						]),
					},
				],
			);
			const flows: [number, number][] = [[0, text.length]];
			for (let i = 0; i < flowCount; i++) flows.push([0, flowEnd(text) - i]);
			const header = readBookHeader(
				record0({
					compression: "none",
					textLength: 0,
					textRecords: 0,
					version: 8,
					skel: 1,
					fdst: 0,
				}),
			);
			return () => kf8Html(text, [fdstRecord(flows), ...skel.records], 0, header, 0);
		};
		const sameFlow = '<link rel="stylesheet" href="kindle:flow:1"/>'.repeat(5_000);
		const { html } = kf8(`<html><head>${sameFlow}</head><body>x</body></html>`, 1, () => 4)();
		expect(html.match(/<style>/g)).toHaveLength(1);

		let manyFlows = "";
		for (let i = 1; i <= 12; i++)
			manyFlows += `<link rel="stylesheet" href="kindle:flow:${i.toString(32)}"/>`;
		const big = `<html><head>${manyFlows}</head><body>${"x".repeat(3 * 1024 * 1024)}</body></html>`;
		expect(kf8(big, 12, (text) => text.length)).toThrow("IMPORT_TOO_LARGE");
	});

	it("refuses an index table with more tags or control bytes than any book has", () => {
		const entries = [{ name: "SKEL0000000", tags: new Map([[1, [0]]]) }];
		const manyTags = indexRecords(
			Array.from({ length: 100 }, (_, i) => [i + 1, 1] as [number, number]),
			entries,
		);
		const header = readBookHeader(
			record0({ compression: "none", textLength: 0, textRecords: 0, version: 8, skel: 0 }),
		);
		const text = enc.encode("<html><body>x</body></html>");
		expect(() => kf8Html(text, manyTags.records, 0, header, 0)).toThrow("IMPORT_DAMAGED");

		const wideControl = indexRecords([[1, 1]], entries);
		new DataView(wideControl.records[0].buffer).setUint32(192 + 8, 0x7fffffff);
		expect(() => kf8Html(text, wideControl.records, 0, header, 0)).toThrow("IMPORT_DAMAGED");
	});

	it("reads stylesheet links in linear time, even a tag full of unclosed link openers", () => {
		const text = enc.encode(
			`<html><head><link rel=stylesheet ${"<link ".repeat(80_000)}></head><body>x</body></html>`,
		);
		const header = readBookHeader(
			record0({ compression: "none", textLength: 0, textRecords: 0, version: 8 }),
		);
		expect(kf8Html(text, [], 0, header, 0).html).not.toContain("<style>");
	});

	it("keeps only the index tags it reads, within a budget for the whole table", () => {
		const table = indexRecords(
			[
				[5, 1],
				[6, 255],
			],
			Array.from({ length: 240 }, (_, i) => ({
				name: `E${String(i).padStart(3, "0")}`,
				tags: new Map([
					[5, [1]],
					[6, Array(255).fill(1)],
				]),
			})),
		);
		const [head, data] = table.records;
		const { entries } = readIndex([head, data], 0, "utf-8");
		expect(entries[0].tags.has(5)).toBe(false);
		expect(entries[0].tags.get(6)).toHaveLength(255);

		const wide = head.slice();
		new DataView(wide.buffer).setUint32(24, 8);
		expect(() => readIndex([wide, ...Array(8).fill(data)], 0, "utf-8")).toThrow("IMPORT_DAMAGED");
	});

	it("stops a HUFF dictionary whose remembered phrases outgrow the limit", () => {
		// 16-bit codes, phrase r coded as 0xffff - r; chains of nested phrases each end in an 8 x 32 KB run.
		const huff = new Uint8Array(24 + 256 * 4 + 32 * 8);
		const hv = new DataView(huff.buffer);
		huff.set(enc.encode("HUFF"));
		hv.setUint32(8, 24);
		hv.setUint32(12, 24 + 1024);
		for (let b = 0; b < 256; b++) hv.setUint32(24 + b * 4, 16);
		for (let len = 1; len <= 32; len++) {
			hv.setUint32(24 + 1024 + (len - 1) * 8, len === 16 ? 0 : 0xffffffff);
			hv.setUint32(24 + 1024 + (len - 1) * 8 + 4, len === 16 ? 0xffff : 0);
		}
		const code = (r: number) => [((0xffff - r) >> 8) & 0xff, (0xffff - r) & 0xff];
		const chains = 128;
		const depth = 31;
		const phrases: { data: Uint8Array; literal: boolean }[] = [
			{ data: new Uint8Array(0x7fff).fill(0x78), literal: true },
			{ data: Uint8Array.from(Array.from({ length: 8 }, () => code(0)).flat()), literal: false },
		];
		for (let j = 0; j < chains; j++)
			for (let k = 0; k < depth; k++) {
				const next = k < depth - 1 ? 2 + j * depth + k + 1 : 1;
				phrases.push({ data: Uint8Array.from(code(next)), literal: false });
			}
		const cdics = phrases.map(({ data, literal }) => {
			const rec = new Uint8Array(20 + data.length);
			const v = new DataView(rec.buffer);
			rec.set(enc.encode("CDIC"));
			v.setUint32(8, phrases.length);
			v.setUint16(16, 2);
			v.setUint16(18, (literal ? 0x8000 : 0) | data.length);
			rec.set(data, 20);
			return rec;
		});
		const text = Uint8Array.from(
			Array.from({ length: chains }, (_, j) => code(2 + j * depth)).flat(),
		);
		const huffCdic = new HuffCdic([huff, ...cdics]);
		expect(() => huffCdic.unpack(text, new TextSink(32 * 1024 * 1024))).toThrow("IMPORT_TOO_LARGE");
	});

	it("stops PalmDOC text that expands past the import limit", async () => {
		const record = new Uint8Array(4096);
		record[0] = 0x41;
		for (let i = 1; i + 1 < record.length; i += 2) {
			record[i] = 0x80;
			record[i + 1] = (1 << 3) | 7;
		}
		const count = 1700;
		const rec0 = record0({ compression: "palmdoc", textLength: 0, textRecords: count, version: 6 });
		rec0.set([0, 0], 242);
		expect(await codeOf(parse(palmDb([rec0, ...Array(count).fill(record)])))).toBe(
			"IMPORT_TOO_LARGE",
		);
	});
});

describe("MOBI probe", () => {
	it("reads title, author and cover without the text", async () => {
		const probe = await probeMobi(combined(), "b.azw");
		expect(probe).toMatchObject({ title: "The Kindle Book", author: "Ada Writer, Bo Second" });
		expect(probe.coverImage).toMatch(/^data:image\/png/);
	});

	it("shows in a folder scan by its extension", async () => {
		const probe = await probeBookMetadata(
			{ kind: "bytes", bytes: kf8Only(), fileName: "b.azw3" },
			{},
		);
		expect(probe).toMatchObject({
			format: "mobi",
			title: "The Kindle Book",
			author: "Ada Writer, Bo Second",
		});
	});
});
