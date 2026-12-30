// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { degrees, PDFDocument } from "@cantoo/pdf-lib";
import { bytesSource, openComicArchive } from "@lesefluss/book-import/comic/archive";
import { buildCbz, pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it, vi } from "vitest";
import type { MarkShape } from "@/services/page-marks/mark-model";
import {
	type DownloadableFont,
	type FontCache,
	type FontIO,
	FontUnavailableError,
	fontUrl,
} from "../fonts";
import { comicWithMarks, ExportRefusedError, pdfWithMarks } from "../writer";

const APP = resolve(__dirname, "../../../../..");
const BUNDLED_URL = "app://bundled/LiberationSans-Regular.ttf";
const bundled = readFileSync(
	resolve(APP, "node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"),
);

const fixture = (name: string) =>
	new Uint8Array(readFileSync(resolve(__dirname, "fixtures", name)));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const sc = fixture("noto-sans-sc-subset.ttf");
const arabic = fixture("noto-sans-arabic-subset.ttf");
const hebrew = fixture("noto-sans-hebrew-subset.ttf");
const FONTS: DownloadableFont[] = [
	{
		id: "noto-sans-arabic",
		subset: "arabic",
		version: "1",
		sha256: sha256(arabic),
		covers: /\p{Script=Arabic}/u,
	},
	{
		id: "noto-sans-hebrew",
		subset: "hebrew",
		version: "1",
		sha256: sha256(hebrew),
		covers: /\p{Script=Hebrew}/u,
	},
	{
		id: "noto-sans-sc",
		subset: "chinese",
		version: "1",
		sha256: sha256(sc),
		covers: /\p{Script=Han}/u,
	},
];
const served = new Map<string, Uint8Array>([
	[BUNDLED_URL, new Uint8Array(bundled)],
	[fontUrl(FONTS[0]), arabic],
	[fontUrl(FONTS[1]), hebrew],
	[fontUrl(FONTS[2]), sc],
]);

function memoryCache(): FontCache & { kept: Map<string, Uint8Array> } {
	const kept = new Map<string, Uint8Array>();
	return {
		kept,
		get: async (url) => kept.get(url) ?? null,
		put: async (url, bytes) => void kept.set(url, bytes),
	};
}

function fontIO(overrides: Partial<FontIO> = {}): FontIO & { asked: string[] } {
	const asked: string[] = [];
	return {
		asked,
		bundledUrl: BUNDLED_URL,
		cache: memoryCache(),
		fonts: FONTS,
		fetch: async (url) => {
			asked.push(url);
			const bytes = served.get(url);
			return bytes
				? new Response(bytes as Uint8Array<ArrayBuffer>)
				: new Response(null, { status: 404 });
		},
		...overrides,
	};
}

const note = (text: string, x = 1000, y = 1000): MarkShape => ({
	kind: "text",
	color: "yellow",
	width: "medium",
	geom: { x, y, w: 8000 },
	text,
});
const rect: MarkShape = {
	kind: "rect",
	color: "blue",
	width: "medium",
	geom: { x1: 1000, y1: 1000, x2: 3000, y2: 2000 },
	text: null,
};

async function samplePdf(rotate = 0) {
	const doc = await PDFDocument.create();
	for (let i = 0; i < 2; i++) {
		const page = doc.addPage([400, 600]);
		page.setCropBox(20, 40, 300, 500);
		page.setRotation(degrees(rotate));
	}
	return doc.save();
}

async function textOf(bytes: Uint8Array, pageNumber: number) {
	const pdf = await getDocument({ data: bytes.slice() }).promise;
	const page = await pdf.getPage(pageNumber);
	const viewport = page.getViewport({ scale: 1 });
	const content = await page.getTextContent();
	const items = content.items.flatMap((item) =>
		"str" in item && item.str.trim() ? [{ str: item.str, transform: item.transform }] : [],
	);
	return { items, viewport, page, pdf };
}

// pdf.js puts stray control characters into shaped Arabic text.
const readable = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "");

describe("pdfWithMarks", () => {
	it("writes notes in Latin, Greek and Cyrillic with the bundled font only", async () => {
		const io = fontIO();
		const out = await pdfWithMarks(
			await samplePdf(),
			[{ page: 1, shape: note("Hello Ωμέγα Привет") }],
			io,
		);
		const { items } = await textOf(out, 2);
		expect(items.map((item) => item.str).join("")).toBe("Hello Ωμέγα Привет");
		expect(io.asked).toEqual([BUNDLED_URL]);
		expect((await textOf(out, 1)).items).toEqual([]);
	});

	it("downloads and keeps the font a Chinese, Arabic or Hebrew note needs", async () => {
		const io = fontIO();
		const marks = [
			{ page: 0, shape: note("你好世界", 1000, 1000) },
			{ page: 0, shape: note("مرحبا بالعالم", 1000, 4000) },
			{ page: 0, shape: note("שלום עולם", 1000, 7000) },
		];
		const out = await pdfWithMarks(await samplePdf(), marks, io);
		const text = readable((await textOf(out, 1)).items.map((item) => item.str).join("|"));
		expect(text).toContain("你好世界");
		expect(text).toContain("مرحبا");
		expect(text).toContain("שלום");
		expect((io.cache as ReturnType<typeof memoryCache>).kept.size).toBe(3);
	});

	it("takes a kept font from the cache without asking the network", async () => {
		const cache = memoryCache();
		cache.kept.set(fontUrl(FONTS[2]), sc);
		const io = fontIO({ cache });
		await pdfWithMarks(await samplePdf(), [{ page: 0, shape: note("你好") }], io);
		expect(io.asked).toEqual([BUNDLED_URL]);
	});

	it.each([
		0, 90, 180, 270,
	])("places a note where the reader shows it on a /Rotate %i page", async (rotate) => {
		const out = await pdfWithMarks(
			await samplePdf(rotate),
			[{ page: 0, shape: note("Here", 2000, 3000) }],
			fontIO(),
		);
		const { items, viewport } = await textOf(out, 1);
		const [x, y] = viewport.convertToViewportPoint(items[0].transform[4], items[0].transform[5]);
		// The reader's page is pdf.js's view at scale 1, /Rotate applied; text starts right of the note's left edge and below its top.
		expect(x / viewport.width).toBeGreaterThan(0.2);
		expect(x / viewport.width).toBeLessThan(0.25);
		expect(y / viewport.height).toBeGreaterThan(0.3);
		expect(y / viewport.height).toBeLessThan(0.36);
	});

	it("strokes a shape in its colour", async () => {
		const out = await pdfWithMarks(await samplePdf(90), [{ page: 0, shape: rect }], fontIO());
		const { page } = await textOf(out, 1);
		const ops = await page.getOperatorList();
		const colours = ops.fnArray.flatMap((fn, i) =>
			fn === OPS.setStrokeRGBColor ? [ops.argsArray[i]] : [],
		);
		expect(colours.flat()).toContain("#3b82f6");
		const transforms = ops.fnArray.flatMap((fn, i) =>
			fn === OPS.transform ? [Array.from(ops.argsArray[i] as number[])] : [],
		);
		expect(transforms, "the marks are drawn in the page as the reader shows it").toContainEqual([
			0, 1, 1, 0, 20, 40,
		]);
	});

	it("leaves the original's bytes as they were", async () => {
		const original = await samplePdf();
		const copy = original.slice();
		await pdfWithMarks(original, [{ page: 0, shape: rect }], fontIO());
		expect(original).toEqual(copy);
	});

	it("refuses an encrypted PDF", async () => {
		const doc = await PDFDocument.load(await samplePdf());
		doc.encrypt({ userPassword: "secret", ownerPassword: "owner" });
		const encrypted = await doc.save();
		await expect(
			pdfWithMarks(encrypted, [{ page: 0, shape: rect }], fontIO()),
		).rejects.toBeInstanceOf(ExportRefusedError);
	});

	it("fails as font unavailable when a font cannot be fetched or does not match its hash", async () => {
		const offline = fontIO({
			fetch: async (url) =>
				url === BUNDLED_URL ? new Response(bundled) : Promise.reject(new TypeError("offline")),
		});
		await expect(
			pdfWithMarks(await samplePdf(), [{ page: 0, shape: note("你好") }], offline),
		).rejects.toBeInstanceOf(FontUnavailableError);
		const tampered = fontIO({
			fetch: async (url) => new Response(url === BUNDLED_URL ? bundled : arabic),
		});
		await expect(
			pdfWithMarks(await samplePdf(), [{ page: 0, shape: note("你好") }], tampered),
		).rejects.toBeInstanceOf(FontUnavailableError);
		expect((tampered.cache as ReturnType<typeof memoryCache>).kept.size).toBe(0);
	});

	it("fetches no font for drawings without notes", async () => {
		const io = fontIO();
		await pdfWithMarks(await samplePdf(), [{ page: 0, shape: rect }], io);
		expect(io.asked).toEqual([]);
	});
});

function crc32(bytes: Uint8Array) {
	let crc = ~0;
	for (const byte of bytes) {
		crc ^= byte;
		for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
	}
	return ~crc >>> 0;
}

/** A decodable grey PNG, so the comic test embeds a real picture. */
function greyPng(width: number, height: number) {
	const chunk = (type: string, data: Uint8Array) => {
		const body = new Uint8Array([...Buffer.from(type, "latin1"), ...data]);
		const out = Buffer.alloc(12 + data.length);
		out.writeUInt32BE(data.length, 0);
		out.set(body, 4);
		out.writeUInt32BE(crc32(body), 8 + data.length);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 0, 0, 0, 0], 8);
	const rows = Buffer.alloc((width + 1) * height, 0x80);
	for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
	return new Uint8Array(
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk("IHDR", header),
			chunk("IDAT", deflateSync(rows)),
			chunk("IEND", new Uint8Array()),
		]),
	);
}

describe("comicWithMarks", () => {
	it("makes one page per picture, sized as the picture, marks drawn on theirs", async () => {
		const cbz = await buildCbz({
			entries: [
				{ name: "01.png", data: greyPng(800, 1200) },
				{ name: "02.png", data: greyPng(1000, 700) },
			],
		});
		const comic = await openComicArchive(bytesSource(cbz));
		const toJpeg = async () => {
			throw new Error("no canvas here");
		};
		const out = await comicWithMarks(
			{ count: comic.pages.length, read: (i) => comic.readPage(i) },
			[{ page: 1, shape: rect }],
			toJpeg,
			fontIO(),
		);
		const doc = await PDFDocument.load(out);
		expect(doc.getPages().map((page) => [page.getWidth(), page.getHeight()])).toEqual([
			[800, 1200],
			[1000, 700],
		]);
		const pdf = await getDocument({ data: out.slice() }).promise;
		const drawn = [];
		for (const number of [1, 2]) {
			const ops = await (await pdf.getPage(number)).getOperatorList();
			drawn.push({
				images: ops.fnArray.filter((fn) => fn === OPS.paintImageXObject).length,
				strokes: ops.fnArray
					.flatMap((fn, i) => (fn === OPS.setStrokeRGBColor ? [ops.argsArray[i]] : []))
					.flat(),
			});
		}
		await pdf.cleanup();
		expect(drawn[0]).toEqual({ images: 1, strokes: [] });
		expect(drawn[1].images).toBe(1);
		expect(drawn[1].strokes).toContain("#3b82f6");
	});

	it("embeds each page's picture before it reads the next, so one page's pixels are held at a time", async () => {
		const pictures = [greyPng(40, 60), greyPng(50, 30)];
		const steps: string[] = [];
		const embedPng = PDFDocument.prototype.embedPng;
		const spy = vi.spyOn(PDFDocument.prototype, "embedPng").mockImplementation(async function (
			this: PDFDocument,
			...args: Parameters<PDFDocument["embedPng"]>
		) {
			const image = await embedPng.apply(this, args);
			const embed = image.embed.bind(image);
			image.embed = async () => {
				steps.push("embed");
				await embed();
			};
			return image;
		});
		try {
			await comicWithMarks(
				{
					count: pictures.length,
					read: async (i) => {
						steps.push(`read ${i}`);
						return pictures[i];
					},
				},
				[],
				vi.fn(),
				fontIO(),
			);
		} finally {
			spy.mockRestore();
		}
		expect(steps.slice(0, 3)).toEqual(["read 0", "embed", "read 1"]);
	});

	it("stops once the embedded pictures pass the size cap, reading no further page", async () => {
		const read = vi.fn(async () => greyPng(40, 60));
		await expect(comicWithMarks({ count: 3, read }, [], vi.fn(), fontIO(), 1)).rejects.toThrow(
			"COMIC_PAGE_TOO_LARGE",
		);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("refuses a page bigger than the reader can draw, before decoding it", async () => {
		const cbz = await buildCbz({ entries: [{ name: "01.png", data: pngHeader(8000, 6000) }] });
		const comic = await openComicArchive(bytesSource(cbz));
		const toJpeg = vi.fn();
		await expect(
			comicWithMarks(
				{ count: comic.pages.length, read: (i) => comic.readPage(i) },
				[],
				toJpeg,
				fontIO(),
			),
		).rejects.toThrow("COMIC_PAGE_TOO_LARGE");
		expect(toJpeg).not.toHaveBeenCalled();
	});
});
