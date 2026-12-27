import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bytesSource,
	COMIC_MAX_INFLATED_BYTES,
	comparePageNames,
	isPageEntry,
	openComicArchive,
} from "../comic/archive";
import { parseComicInfo } from "../comic/comic-info";
import { pageImageOf } from "../comic/page-image";
import { ZIP_LIMITS } from "../comic/zip";
import { cbzParser } from "../parsers/cbz";
import { pickParser } from "../parsers/registry";
import type { PdfByteSource } from "../pdf/range";
import { probeBookMetadata } from "../probe";
import { buildCbz, comicInfoXml, pngHeader } from "../test-fixtures/build-cbz";

const page = (name: string, deflate = false) => ({ name, data: pngHeader(800, 1200), deflate });

const parseBytes = async (bytes: ArrayBuffer, fileName = "Comic.cbz") =>
	cbzParser.parse({ kind: "bytes", bytes, fileName });

const codeOf = async (work: Promise<unknown>) => {
	try {
		await work;
		return "resolved";
	} catch (err) {
		return (err as Error).message;
	}
};

/** A JPEG header of `width` x `height`, with an EXIF orientation when one is given. */
function jpegHeader(width: number, height: number, orientation: number | null): Uint8Array {
	const exif = [
		...[0x45, 0x78, 0x69, 0x66, 0, 0],
		...[0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8],
		...[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation ?? 1, 0, 0],
		...[0, 0, 0, 0],
	];
	const app1 = orientation == null ? [] : [0xff, 0xe1, 0, exif.length + 2, ...exif];
	const sof = [0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3];
	return new Uint8Array([0xff, 0xd8, ...app1, ...sof, ...new Array(9).fill(0), 0xff, 0xd9]);
}

/** A byte source that records every read, to prove nothing reads the archive whole. */
function countingSource(bytes: ArrayBuffer) {
	const inner = bytesSource(bytes);
	const reads: number[] = [];
	const source: PdfByteSource = {
		size: inner.size,
		read: (offset, length) => {
			reads.push(length);
			return inner.read(offset, length);
		},
	};
	return { source, reads };
}

describe("page entries", () => {
	it("orders pages naturally, folder by folder", () => {
		const names = ["10.jpg", "2.jpg", "1.jpg", "ch10/1.jpg", "ch2/1.jpg", "Page 3.png"];
		expect([...names].sort(comparePageNames)).toEqual([
			"1.jpg",
			"2.jpg",
			"10.jpg",
			"ch2/1.jpg",
			"ch10/1.jpg",
			"Page 3.png",
		]);
	});

	it("leaves out traversal, absolute, hidden, resource-fork, nested-archive and non-image entries", () => {
		for (const name of [
			"../evil.jpg",
			"a/../../evil.jpg",
			"/etc/evil.jpg",
			"C:/evil.jpg",
			".hidden.jpg",
			"__MACOSX/._1.jpg",
			"inner.cbz",
			"inner.zip",
			"notes.txt",
			"folder/",
			"a//b.jpg",
		])
			expect(isPageEntry(name), name).toBe(false);
		expect(isPageEntry("ch1/001.JPG")).toBe(true);
		expect(isPageEntry("x.webp")).toBe(true);
	});

	it("takes a JPEG turned by its EXIF orientation at its turned size", () => {
		expect(pageImageOf(jpegHeader(800, 1200, 6))?.size).toEqual({ width: 1200, height: 800 });
		expect(pageImageOf(jpegHeader(800, 1200, 3))?.size).toEqual({ width: 800, height: 1200 });
		expect(pageImageOf(jpegHeader(800, 1200, null))?.size).toEqual({ width: 800, height: 1200 });
	});

	it("reads the EXIF orientation past an XMP segment written before it", () => {
		const xmp = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0<x/>");
		const jpeg = jpegHeader(800, 1200, 6);
		const withXmp = new Uint8Array([
			0xff,
			0xd8,
			0xff,
			0xe1,
			0,
			xmp.length + 2,
			...xmp,
			...jpeg.subarray(2),
		]);
		expect(pageImageOf(withXmp)?.size).toEqual({ width: 1200, height: 800 });
	});

	it("sizes a page only by its own type's header, never by an SVG tag inside it", () => {
		const text = new TextEncoder().encode("<svg width='1' height='1'></svg>");
		const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0, text.length + 2, ...text]);
		expect(pageImageOf(jpeg)).toBeNull();
	});

	it("sniffs a page by its bytes, not its name", () => {
		expect(pageImageOf(pngHeader(10, 20))).toEqual({
			type: "image/png",
			size: { width: 10, height: 20 },
		});
		expect(pageImageOf(new TextEncoder().encode("<svg width='9' height='9'></svg>"))).toBeNull();
		expect(pageImageOf(new TextEncoder().encode("not an image at all"))).toBeNull();
	});
});

describe("cbz import", () => {
	it("imports the images as pages in natural order, deflated or stored", async () => {
		const bytes = await buildCbz({
			entries: [page("10.png", true), page("2.png"), page("1.png", true), page("notes.txt")],
		});
		const payload = await parseBytes(bytes, "My Comic.cbz");
		expect(payload).toMatchObject({
			content: "",
			title: "My Comic",
			fileFormat: "cbz",
			pageCount: 3,
			chapters: null,
			pageDirection: null,
		});
		expect(payload.original?.extension).toBe("cbz");
		const comic = await openComicArchive(bytesSource(bytes));
		expect(comic.pages.map((p) => p.name)).toEqual(["1.png", "2.png", "10.png"]);
		expect(pageImageOf(await comic.readPage(2))?.size).toEqual({ width: 800, height: 1200 });
	});

	it("reads Zip64 records", async () => {
		const comic = await openComicArchive(
			bytesSource(await buildCbz({ entries: [page("1.png", true), page("2.png")], zip64: true })),
		);
		expect(comic.pages.map((p) => p.name)).toEqual(["1.png", "2.png"]);
		expect(pageImageOf(await comic.readPage(0))).not.toBeNull();
	});

	it("takes title, writer, series, number, volume and direction from ComicInfo.xml", async () => {
		const info = comicInfoXml(
			"<Series>Saga</Series><Number>12</Number><Volume>2012</Volume><Writer>B. K. Vaughan</Writer><Manga>YesAndRightToLeft</Manga>",
		);
		const payload = await parseBytes(
			await buildCbz({ entries: [page("1.png"), { name: "ComicInfo.xml", data: info }] }),
		);
		expect(payload).toMatchObject({
			title: "Saga 12",
			author: "B. K. Vaughan",
			seriesName: "Saga",
			seriesIndex: 12,
			seriesVolume: "2012",
			pageDirection: "rtl",
			pageCount: 1,
		});
	});

	it("takes the description from ComicInfo's Summary, and none without ComicInfo (LESE-427)", async () => {
		const info = comicInfoXml("<Title>Thor</Title><Summary>Collects Thor #1-4</Summary>");
		const [withInfo, without] = await Promise.all(
			[
				buildCbz({ entries: [page("1.png"), { name: "ComicInfo.xml", data: info }] }),
				buildCbz({ entries: [page("1.png")] }),
			].map(async (bytes) => parseBytes(await bytes)),
		);
		expect(withInfo.description).toBe("Collects Thor #1-4");
		expect(without).toMatchObject({ title: "Comic", description: null, pageCount: 1 });
	});

	it("keeps a series and number the sync limits refuse out of the book's series", async () => {
		const info = comicInfoXml(`<Series>${"S".repeat(300)}</Series><Number>200000</Number>`);
		const payload = await parseBytes(
			await buildCbz({ entries: [page("1.png"), { name: "ComicInfo.xml", data: info }] }),
		);
		expect(payload.seriesName).toHaveLength(200);
		expect(payload.seriesIndex).toBeNull();
	});

	it("caps a long volume and drops it without a series", async () => {
		const long = comicInfoXml(`<Series>Saga</Series><Volume>${"9".repeat(40)}</Volume>`);
		const noSeries = comicInfoXml("<Volume>2012</Volume>");
		const [withLong, without] = await Promise.all(
			[long, noSeries].map(async (info) =>
				parseBytes(
					await buildCbz({ entries: [page("1.png"), { name: "ComicInfo.xml", data: info }] }),
				),
			),
		);
		expect(withLong.seriesVolume).toHaveLength(20);
		expect(without.seriesVolume).toBeNull();
	});

	it("reads by range: only the tail, the directory and ComicInfo, never the whole file", async () => {
		const big = new Uint8Array(512 * 1024);
		big.set(pngHeader(800, 1200));
		const bytes = await buildCbz({
			entries: Array.from({ length: 8 }, (_, i) => ({ name: `${i}.png`, data: big })),
		});
		const { source, reads } = countingSource(bytes);
		await openComicArchive(source);
		expect(Math.max(...reads)).toBeLessThan(bytes.byteLength / 4);
		expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(80 * 1024);
	});

	it("routes .cbz files to the comic parser, and through the zip dispatcher in the book-format importer, which tells a zipped FB2 apart", async () => {
		const input = { kind: "bytes" as const, bytes: new ArrayBuffer(0), fileName: "x.CBZ" };
		expect((await pickParser(input)).id).toBe("cbz");
		expect((await pickParser(input, { bookFormat: {} })).id).toBe("zip-format");
	});

	it("probes a scanned comic's title from ComicInfo", async () => {
		const bytes = await buildCbz({
			entries: [
				page("1.png"),
				{ name: "ComicInfo.xml", data: comicInfoXml("<Title>Watchmen</Title>") },
			],
		});
		expect(await probeBookMetadata({ kind: "bytes", bytes, fileName: "w.cbz" })).toMatchObject({
			title: "Watchmen",
			format: "cbz",
		});
	});
});

describe("cbz refusals", () => {
	it("refuses an archive with no image pages", async () => {
		const bytes = await buildCbz({ entries: [page("notes.txt"), page("../1.png")] });
		expect(await codeOf(parseBytes(bytes))).toBe("COMIC_NO_PAGES");
	});

	it("refuses encrypted pages with their own code", async () => {
		const bytes = await buildCbz({ entries: [{ ...page("1.png"), flags: 1 }] });
		expect(await codeOf(parseBytes(bytes))).toBe("COMIC_ENCRYPTED");
		const aes = await buildCbz({ entries: [{ ...page("1.png"), method: 99 }] });
		expect(await codeOf(parseBytes(aes))).toBe("COMIC_ENCRYPTED");
	});

	it("calls a RAR or 7z renamed to .cbz unsupported, not damaged", async () => {
		const rar = new Uint8Array(64);
		rar.set(new TextEncoder().encode("Rar!"));
		expect(await codeOf(parseBytes(rar.buffer))).toBe("COMIC_UNSUPPORTED");
		const sevenZip = new Uint8Array(64);
		sevenZip.set([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
		expect(await codeOf(parseBytes(sevenZip.buffer))).toBe("COMIC_UNSUPPORTED");
	});

	it("refuses an unknown compression method", async () => {
		const bytes = await buildCbz({ entries: [{ ...page("1.png"), method: 12 }] });
		expect(await codeOf(parseBytes(bytes))).toBe("COMIC_UNSUPPORTED");
	});

	it("refuses a page declared past the entry cap or the inflation ratio, unread", async () => {
		const huge = await buildCbz({
			entries: [{ ...page("1.png", true), declaredSize: ZIP_LIMITS.entryBytes + 1 }],
		});
		expect(await codeOf(parseBytes(huge))).toBe("IMPORT_TOO_LARGE");
		const bomb = await buildCbz({
			entries: [{ name: "1.png", data: new Uint8Array(4 * 1024 * 1024), deflate: true }],
		});
		expect(await codeOf(parseBytes(bomb))).toBe("IMPORT_TOO_LARGE");
	});

	it("refuses a page declared past the entry cap even when its ratio is plausible", async () => {
		const bytes = await buildCbz({
			entries: [
				{
					...page("1.png"),
					deflate: true,
					declaredSize: ZIP_LIMITS.entryBytes + 1,
					declaredCompressedSize: ZIP_LIMITS.entryBytes,
				},
			],
		});
		expect(await codeOf(openComicArchive(bytesSource(bytes)))).toBe("IMPORT_TOO_LARGE");
	});

	it("refuses a page whose stored size is more than deflate could ever need", async () => {
		const bytes = await buildCbz({
			entries: [{ ...page("1.png", true), declaredSize: 1000, declaredCompressedSize: 0x7fffffff }],
		});
		expect(await codeOf(openComicArchive(bytesSource(bytes)))).toBe("COMIC_DAMAGED");
	});

	it("opens an incompressible page that deflate stored larger than its size", async () => {
		const noise = new Uint8Array(1 << 20);
		let seed = 1;
		for (let i = 0; i < noise.length; i++) {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			noise[i] = seed >>> 24;
		}
		const data = new Uint8Array([...pngHeader(800, 1200), ...noise]);
		const bytes = await buildCbz({ entries: [{ name: "1.png", data, deflate: true }] });
		const view = new DataView(bytes);
		const directory = view.getUint32(bytes.byteLength - 22 + 16, true);
		const previousBound = data.length + Math.ceil(data.length / 0xffff) * 5 + 64;
		expect(view.getUint32(directory + 20, true)).toBeGreaterThan(previousBound);
		const comic = await openComicArchive(bytesSource(bytes));
		expect((await comic.readPage(0)).length).toBe(data.length);
	});

	it("refuses pages that together inflate past the comic cap", async () => {
		const each = ZIP_LIMITS.entryBytes;
		const count = Math.floor(COMIC_MAX_INFLATED_BYTES / each) + 1;
		const entries = Array.from({ length: count }, (_, i) => ({
			...page(`${i}.png`, true),
			declaredSize: each,
			declaredCompressedSize: each,
		}));
		expect(await codeOf(openComicArchive(bytesSource(await buildCbz({ entries }))))).toBe(
			"IMPORT_TOO_LARGE",
		);
	});

	it("takes a streamed comic whose pages together inflate past the comic cap (LESE-366)", async () => {
		const each = ZIP_LIMITS.entryBytes;
		const count = Math.floor(COMIC_MAX_INFLATED_BYTES / each) + 1;
		const entries = Array.from({ length: count }, (_, i) => ({
			...page(`${i}.png`, true),
			declaredSize: each,
			declaredCompressedSize: each,
		}));
		const source = bytesSource(await buildCbz({ entries }));
		expect((await openComicArchive(source, undefined, { streamed: true })).pages).toHaveLength(
			count,
		);
		const payload = await cbzParser.parse(
			{ kind: "range", source, fileName: "Huge.cbz" },
			undefined,
			{ streamed: true },
		);
		expect(payload.pageCount).toBe(count);
		expect(await codeOf(cbzParser.parse({ kind: "range", source, fileName: "Huge.cbz" }))).toBe(
			"IMPORT_TOO_LARGE",
		);
	});

	it("refuses a central directory past its cap", async () => {
		const bytes = await buildCbz({ entries: [page("1.png")] });
		new DataView(bytes).setUint32(
			bytes.byteLength - 10,
			ZIP_LIMITS.centralDirectoryBytes + 1,
			true,
		);
		expect(await codeOf(parseBytes(bytes))).toBe("IMPORT_TOO_LARGE");
	});

	it("stops a page that inflates past the size it declared", async () => {
		const data = new Uint8Array(4096);
		data.set(pngHeader(10, 10));
		const bytes = await buildCbz({
			entries: [{ name: "1.png", data, deflate: true, declaredSize: 100 }],
		});
		const comic = await openComicArchive(bytesSource(bytes));
		expect(await codeOf(comic.readPage(0))).toBe("IMPORT_TOO_LARGE");
	});

	it("stops a deflate bomb far past its declared size without inflating it all", async () => {
		const data = new Uint8Array(32 * 1024 * 1024);
		data.set(pngHeader(10, 10));
		const bytes = await buildCbz({
			entries: [{ name: "1.png", data, deflate: true, declaredSize: 2 * 1024 * 1024 }],
		});
		const comic = await openComicArchive(bytesSource(bytes));
		expect(await codeOf(comic.readPage(0))).toBe("IMPORT_TOO_LARGE");
		expect(pageImageOf(await comic.readPageHead(0, 1024))?.size).toEqual({ width: 10, height: 10 });
	});

	it("calls a page that inflates short of its declared size damaged", async () => {
		const data = new Uint8Array(4096);
		data.set(pngHeader(10, 10));
		for (let i = 33; i < data.length; i++) data[i] = (i * 31) % 251;
		const bytes = await buildCbz({
			entries: [{ name: "1.png", data, deflate: true, declaredSize: 5000 }],
		});
		const comic = await openComicArchive(bytesSource(bytes));
		expect(await codeOf(comic.readPage(0))).toBe("COMIC_DAMAGED");
	});

	it("refuses a stored page whose sizes disagree, and a truncated or foreign file", async () => {
		const lying = await buildCbz({ entries: [{ ...page("1.png"), declaredSize: 10 }] });
		expect(await codeOf(parseBytes(lying))).toBe("COMIC_DAMAGED");
		const whole = await buildCbz({ entries: [page("1.png")] });
		expect(await codeOf(parseBytes(whole.slice(0, whole.byteLength - 4)))).toBe("COMIC_DAMAGED");
		expect(await codeOf(parseBytes(new TextEncoder().encode("plain text").buffer))).toBe(
			"COMIC_DAMAGED",
		);
	});

	it("refuses more entries than the cap before reading the directory", async () => {
		const bytes = await buildCbz({ entries: [page("1.png")] });
		const view = new DataView(bytes);
		view.setUint16(bytes.byteLength - 12, ZIP_LIMITS.entries + 1, true);
		view.setUint16(bytes.byteLength - 14, ZIP_LIMITS.entries + 1, true);
		expect(await codeOf(parseBytes(bytes))).toBe("IMPORT_TOO_LARGE");
	});
});

describe("ComicInfo.xml", () => {
	const parser = new DOMParser();

	it("ignores a document with a DOCTYPE or entities", () => {
		const xml = new TextEncoder().encode(
			'<?xml version="1.0"?><!DOCTYPE c [<!ENTITY x "boom">]><ComicInfo><Title>&x;</Title></ComicInfo>',
		);
		expect(parseComicInfo(xml, parser)).toBeNull();
	});

	it("ignores malformed XML and a foreign root", () => {
		expect(parseComicInfo(new TextEncoder().encode("<ComicInfo><Title>"), parser)).toBeNull();
		expect(parseComicInfo(new TextEncoder().encode("<Other/>"), parser)).toBeNull();
	});

	it("reads Summary as plain text: tags and entities out, paragraphs kept (LESE-427)", () => {
		const info = parseComicInfo(
			comicInfoXml(
				"<Summary>  &lt;p&gt;Collects &lt;i&gt;Ultimate Comics Thor&lt;/i&gt; #1-4.&lt;/p&gt;&lt;p&gt;Gods &amp;amp; men&amp;#39;s   war&lt;br/&gt;a &lt; b&lt;/p&gt;  </Summary>",
			),
			parser,
		);
		expect(info?.summary).toBe("Collects Ultimate Comics Thor #1-4.\nGods & men's war\na < b");
	});

	it("caps a long Summary at the description limit, and has none without one", () => {
		const long = parseComicInfo(comicInfoXml(`<Summary>${"y".repeat(25_000)}</Summary>`), parser);
		expect(long?.summary).toHaveLength(20_000);
		expect(
			parseComicInfo(comicInfoXml("<Summary> &lt;p&gt;&lt;/p&gt; </Summary>"), parser)?.summary,
		).toBeNull();
		expect(parseComicInfo(comicInfoXml("<Title>T</Title>"), parser)?.summary).toBeNull();
	});

	it("reads the cover page and caps fields", () => {
		const info = parseComicInfo(
			comicInfoXml(
				`<Title>${"x".repeat(900)}</Title><Number>abc</Number><PageCount>24</PageCount><Pages><Page Image="0"/><Page Image="2" Type="FrontCover"/></Pages>`,
			),
			parser,
		);
		expect(info?.title).toHaveLength(500);
		expect(info).toMatchObject({
			number: null,
			pageCount: 24,
			coverIndex: 2,
			isRightToLeft: false,
		});
	});

	it("leaves out the pages it marks deleted and finds its cover among the rest", async () => {
		const info = comicInfoXml(
			'<Pages><Page Image="0" Type="Deleted"/><Page Image="2" Type="FrontCover"/><Page Image="3" Type="Deleted"/></Pages>',
		);
		const pages = ["1.png", "2.png", "3.png", "4.png", "5.png"].map((name) => page(name));
		const bytes = await buildCbz({ entries: [...pages, { name: "ComicInfo.xml", data: info }] });
		const comic = await openComicArchive(bytesSource(bytes));
		expect(comic.pages.map((p) => p.name)).toEqual(["2.png", "3.png", "5.png"]);
		expect(comic.coverIndex).toBe(1);
		expect((await parseBytes(bytes)).pageCount).toBe(3);
	});

	it("maps the pages it marks DoublePage past the deleted ones", async () => {
		const info = comicInfoXml(
			'<Pages><Page Image="0" Type="Deleted"/><Page Image="2" DoublePage="True"/><Page Image="3" DoublePage="false"/><Page Image="1" Type="Deleted" DoublePage="true"/></Pages>',
		);
		const pages = ["1.png", "2.png", "3.png", "4.png"].map((name) => page(name));
		const bytes = await buildCbz({ entries: [...pages, { name: "ComicInfo.xml", data: info }] });
		const comic = await openComicArchive(bytesSource(bytes));
		expect(comic.pages.map((p) => p.name)).toEqual(["3.png", "4.png"]);
		expect([...comic.doublePages]).toEqual([0]);
	});

	it("fails the open when ComicInfo cannot be read, so no device counts other pages", async () => {
		const info = comicInfoXml('<Pages><Page Image="0" Type="Deleted"/></Pages>');
		const bytes = await buildCbz({
			entries: [page("1.png"), page("2.png"), { name: "ComicInfo.xml", data: info }],
		});
		const inner = bytesSource(bytes);
		const infoAt = new Uint8Array(bytes).lastIndexOf(0x3c, bytes.byteLength) - info.byteLength;
		const flaky: PdfByteSource = {
			size: inner.size,
			read: (offset, length) =>
				length === info.byteLength && offset > infoAt - 64
					? Promise.reject(new Error("FILE_READ_FAILED"))
					: inner.read(offset, length),
		};
		expect(await codeOf(openComicArchive(flaky))).toBe("FILE_READ_FAILED");
	});

	it("reads a page Type written as a list of flags", () => {
		const info = parseComicInfo(
			comicInfoXml(
				'<Pages><Page Image="0" Type="Deleted Other"/><Page Image="1" Type="FrontCover Story"/></Pages>',
			),
			parser,
		);
		expect(info?.coverIndex).toBe(1);
		expect([...(info?.deletedIndexes ?? [])]).toEqual([0]);
	});

	it("keeps every page when ComicInfo deletes them all", async () => {
		const info = comicInfoXml('<Pages><Page Image="0" Type="Deleted"/></Pages>');
		const bytes = await buildCbz({
			entries: [page("1.png"), { name: "ComicInfo.xml", data: info }],
		});
		expect((await openComicArchive(bytesSource(bytes))).pages).toHaveLength(1);
	});
});

describe("cbz cover", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("decodes the page ComicInfo marks as the front cover, else the first", async () => {
		const decoded: number[] = [];
		vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
			const head = new DataView(await blob.slice(0, 24).arrayBuffer());
			decoded.push(head.getUint32(16));
			return { width: 10, height: 15, close() {} };
		});
		vi.stubGlobal(
			"OffscreenCanvas",
			class {
				constructor(
					readonly width: number,
					readonly height: number,
				) {}
				getContext() {
					return {
						drawImage() {},
						getImageData: (_x: number, _y: number, w: number, h: number) => ({
							data: new Uint8ClampedArray(w * h * 4).fill(255),
						}),
					};
				}
				async convertToBlob({ type }: { type: string }) {
					return new Blob([new Uint8Array(100)], { type });
				}
			},
		);
		const pages = [100, 200, 300].map((width, i) => ({
			name: `${i + 1}.png`,
			data: pngHeader(width, 1200),
		}));
		const cover = comicInfoXml('<Pages><Page Image="2" Type="FrontCover"/></Pages>');
		const marked = await parseBytes(
			await buildCbz({ entries: [...pages, { name: "ComicInfo.xml", data: cover }] }),
		);
		expect(marked.coverImage).toMatch(/^data:image\//);
		expect(decoded).toEqual([300]);
		await parseBytes(await buildCbz({ entries: pages }));
		expect(decoded).toEqual([300, 100]);
	});
});
