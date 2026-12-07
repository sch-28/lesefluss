// @vitest-environment node
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { centralRecord, crc32, endRecords, ZipWriter } from "../zip";

async function build(add: (zip: ZipWriter) => Promise<void>): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	const zip = new ZipWriter(
		async (chunk) => {
			chunks.push(chunk);
		},
		new Date(2026, 10, 19, 4, 30, 10),
	);
	await add(zip);
	const total = await zip.finish();
	const out = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	expect(at).toBe(total);
	return out;
}

describe("crc32", () => {
	it("matches the reference check value", () => {
		expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
	});
});

describe("ZipWriter", () => {
	it("writes an archive another zip reader opens, stored and deflated entries alike", async () => {
		const text = "Kafka am Strand. ".repeat(500);
		const binary = new Uint8Array(256).map((_, i) => i);
		const bytes = await build(async (zip) => {
			await zip.add("data/books.json", text, true);
			await zip.add("books/b1/images/0.png", binary);
			await zip.add("books/ü/empty.txt", "", true);
		});
		const read = await JSZip.loadAsync(bytes, { checkCRC32: true });
		expect(Object.keys(read.files).sort()).toEqual([
			"books/b1/images/0.png",
			"books/ü/empty.txt",
			"data/books.json",
		]);
		expect(await read.file("data/books.json")?.async("string")).toBe(text);
		expect(await read.file("books/b1/images/0.png")?.async("uint8array")).toEqual(binary);
		expect(await read.file("books/ü/empty.txt")?.async("string")).toBe("");
		expect(bytes.length).toBeLessThan(text.length);
	});

	it("keeps an entry stored when deflate would not make it smaller", async () => {
		const noise = new Uint8Array(64).map((_, i) => (i * 167 + 13) % 251);
		const bytes = await build((zip) => zip.add("noise.bin", noise, true));
		const method = new DataView(bytes.buffer).getUint16(8, true);
		expect(method).toBe(0);
		const read = await JSZip.loadAsync(bytes, { checkCRC32: true });
		expect(await read.file("noise.bin")?.async("uint8array")).toEqual(noise);
	});

	it("switches to ZIP64 end records past 65535 entries", async () => {
		const count = 65_540;
		const bytes = await build(async (zip) => {
			for (let i = 0; i < count; i++) await zip.add(`f/${i}`, "x");
		});
		const view = new DataView(bytes.buffer);
		const end = bytes.length - 22;
		expect(view.getUint32(end, true)).toBe(0x06054b50);
		expect(view.getUint16(end + 10, true)).toBe(0xffff);
		const locator = end - 20;
		expect(view.getUint32(locator, true)).toBe(0x07064b50);
		const zip64End = Number(view.getBigUint64(locator + 8, true));
		expect(view.getUint32(zip64End, true)).toBe(0x06064b50);
		expect(Number(view.getBigUint64(zip64End + 32, true))).toBe(count);
		const read = await JSZip.loadAsync(bytes);
		expect(Object.keys(read.files)).toHaveLength(count);
	});

	it("points at an entry past 4 GB through a ZIP64 extra field", () => {
		const offset = 5 * 2 ** 30 + 7;
		const name = new TextEncoder().encode("books/b1/original.epub");
		const record = centralRecord(
			{ name, crc: 1, method: 0, compressedSize: 10, size: 10, offset },
			{ time: 0, date: 0 },
		);
		const view = new DataView(record.buffer);
		expect(view.getUint16(6, true)).toBe(45);
		expect(view.getUint32(42, true)).toBe(0xffffffff);
		expect(view.getUint16(30, true)).toBe(12);
		const extra = 46 + name.length;
		expect(view.getUint16(extra, true)).toBe(0x0001);
		expect(view.getUint16(extra + 2, true)).toBe(8);
		expect(Number(view.getBigUint64(extra + 4, true))).toBe(offset);
	});

	it("keeps an entry below 4 GB without the extra field", () => {
		const name = new TextEncoder().encode("a");
		const record = centralRecord(
			{ name, crc: 1, method: 0, compressedSize: 1, size: 1, offset: 2 ** 32 - 2 },
			{ time: 0, date: 0 },
		);
		expect(record.length).toBe(46 + 1);
		expect(new DataView(record.buffer).getUint32(42, true)).toBe(2 ** 32 - 2);
	});

	it("writes ZIP64 end records when the central directory starts past 4 GB", () => {
		const centralStart = 4 * 2 ** 30 + 100;
		const records = endRecords(3, centralStart, 200);
		const view = new DataView(records.buffer);
		expect(view.getUint32(0, true)).toBe(0x06064b50);
		expect(Number(view.getBigUint64(32, true))).toBe(3);
		expect(Number(view.getBigUint64(48, true))).toBe(centralStart);
		expect(view.getUint32(56, true)).toBe(0x07064b50);
		expect(Number(view.getBigUint64(64, true))).toBe(centralStart + 200);
		const end = records.length - 22;
		expect(view.getUint32(end, true)).toBe(0x06054b50);
		expect(view.getUint16(end + 10, true)).toBe(3);
		expect(view.getUint32(end + 16, true)).toBe(0xffffffff);
		expect(endRecords(3, 100, 200)).toHaveLength(22);
	});
});

describe("a streamed ZipWriter entry", () => {
	it("is written in pieces another zip reader opens, its sizes after the data", async () => {
		const pieces = [new Uint8Array(300).fill(7), new Uint8Array(0), new Uint8Array(41).fill(9)];
		const bytes = await build(async (zip) => {
			await zip.add("first.txt", "before", true);
			await zip.begin("originals/a.pdf");
			for (const piece of pieces) await zip.append(piece);
			await zip.end();
			await zip.add("last.txt", "after", true);
		});
		const read = await JSZip.loadAsync(bytes, { checkCRC32: true });
		const file = await read.file("originals/a.pdf")?.async("uint8array");
		expect(file).toEqual(new Uint8Array([...pieces[0], ...pieces[2]]));
		expect(await read.file("last.txt")?.async("string")).toBe("after");
	});

	it("keeps any other entry out while one is open", async () => {
		const zip = new ZipWriter(async () => {});
		await zip.begin("a.pdf");
		await expect(zip.add("b.txt", "b")).rejects.toThrow(/still open/);
		await expect(zip.begin("c.pdf")).rejects.toThrow(/still open/);
		await expect(zip.finish()).rejects.toThrow(/still open/);
	});
});
