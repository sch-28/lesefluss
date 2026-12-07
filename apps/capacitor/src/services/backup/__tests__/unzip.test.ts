// @vitest-environment node
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
	readZipEntries,
	readZipEntry,
	streamZipEntry,
	type ZipEntry,
	ZipReadError,
} from "../unzip";
import { ZipWriter } from "../zip";

async function build(add: (zip: ZipWriter) => Promise<void>): Promise<Blob> {
	const chunks: Uint8Array[] = [];
	const zip = new ZipWriter(async (chunk) => {
		chunks.push(chunk);
	});
	await add(zip);
	await zip.finish();
	return new Blob(chunks as BlobPart[]);
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function entry(entries: Map<string, ZipEntry>, name: string): ZipEntry {
	const found = entries.get(name);
	if (!found) throw new Error(`no entry ${name}`);
	return found;
}

describe("readZipEntries", () => {
	it("reads back what ZipWriter wrote, stored and deflated", async () => {
		const long = "Kafka am Strand. ".repeat(500);
		const binary = new Uint8Array(256).map((_, i) => i);
		const blob = await build(async (zip) => {
			await zip.add("data/books.json", long, true);
			await zip.add("books/b1/images/0.png", binary);
			await zip.add("books/ü/empty.txt", "", true);
		});
		const entries = await readZipEntries(blob);
		expect([...entries.keys()].sort()).toEqual([
			"books/b1/images/0.png",
			"books/ü/empty.txt",
			"data/books.json",
		]);
		const books = entry(entries, "data/books.json");
		expect(books.method).toBe(8);
		expect(text(await readZipEntry(blob, books))).toBe(long);
		expect(await readZipEntry(blob, entry(entries, "books/b1/images/0.png"))).toEqual(binary);
		expect(await readZipEntry(blob, entry(entries, "books/ü/empty.txt"))).toEqual(new Uint8Array());
	});

	it("reads a zip another tool wrote, with data descriptors and a comment", async () => {
		const other = new JSZip();
		other.file("manifest.json", '{"a":1}');
		other.file("big.txt", "x".repeat(10_000));
		const bytes = await other.generateAsync({
			type: "uint8array",
			compression: "DEFLATE",
			streamFiles: true,
			comment: "made elsewhere",
		});
		const blob = new Blob([bytes as BlobPart]);
		const entries = await readZipEntries(blob);
		expect(text(await readZipEntry(blob, entry(entries, "manifest.json")))).toBe('{"a":1}');
		expect(text(await readZipEntry(blob, entry(entries, "big.txt")))).toBe("x".repeat(10_000));
	});

	it("refuses a file that is not a zip", async () => {
		await expect(readZipEntries(new Blob(["just some text"]))).rejects.toBeInstanceOf(ZipReadError);
	});

	it("refuses an entry whose bytes do not match its checksum", async () => {
		const blob = await build((zip) => zip.add("a.txt", "hello world"));
		const bytes = new Uint8Array(await blob.arrayBuffer());
		bytes[30 + "a.txt".length] ^= 0xff;
		const damaged = new Blob([bytes as BlobPart]);
		const entries = await readZipEntries(damaged);
		await expect(readZipEntry(damaged, entry(entries, "a.txt"))).rejects.toThrow(/Damaged/);
	});

	it("stops inflating an entry at the size it declares", async () => {
		const blob = await build((zip) => zip.add("bomb.txt", "a".repeat(100_000), true));
		const entries = await readZipEntries(blob);
		const bomb = { ...entry(entries, "bomb.txt"), size: 1_000 };
		await expect(readZipEntry(blob, bomb)).rejects.toThrow(/larger than it claims/);
	});

	it("refuses a central record that points at another entry's data", async () => {
		const blob = await build(async (zip) => {
			await zip.add("a.txt", "a".repeat(10_000), true);
			await zip.add("b.txt", "b", true);
		});
		const entries = await readZipEntries(blob);
		const alias = { ...entry(entries, "a.txt"), name: "b.txt" };
		await expect(readZipEntry(blob, alias)).rejects.toThrow(/Damaged/);
	});

	it("refuses an entry that claims more than a backup ever holds", async () => {
		const blob = await build((zip) => zip.add("huge.txt", "a", true));
		const entries = await readZipEntries(blob);
		const huge = { ...entry(entries, "huge.txt"), size: 2 ** 40 };
		await expect(readZipEntry(blob, huge)).rejects.toThrow(/too large/);
	});
});

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
	const out: Uint8Array[] = [];
	for await (const chunk of stream) out.push(chunk);
	return out;
}

describe("streamZipEntry", () => {
	const binary = new Uint8Array(10_000).map((_, i) => i % 251);

	it("reads a streamed stored entry and a deflated one back in pieces", async () => {
		const blob = await build(async (zip) => {
			await zip.begin("originals/a.pdf");
			await zip.append(binary.subarray(0, 6_000));
			await zip.append(binary.subarray(6_000));
			await zip.end();
			await zip.add("data/books.json", "Kafka am Strand. ".repeat(500), true);
		});
		const entries = await readZipEntries(blob);
		const stored = await collect(streamZipEntry(blob, entry(entries, "originals/a.pdf"), 4_096));
		expect(stored.map((c) => c.length)).toEqual([4_096, 4_096, 1_808]);
		expect(new Uint8Array(stored.flatMap((c) => [...c]))).toEqual(binary);
		const deflated = await collect(streamZipEntry(blob, entry(entries, "data/books.json"), 4_096));
		expect(text(new Uint8Array(deflated.flatMap((c) => [...c])))).toBe(
			"Kafka am Strand. ".repeat(500),
		);
	});

	it("fails at the end on a checksum or size that does not match, and on a bomb at once", async () => {
		const blob = await build(async (zip) => {
			await zip.add("a.pdf", binary);
			await zip.add("bomb.txt", "a".repeat(100_000), true);
		});
		const entries = await readZipEntries(blob);
		const badCrc = { ...entry(entries, "a.pdf"), crc: 1 };
		await expect(collect(streamZipEntry(blob, badCrc, 4_096))).rejects.toThrow(ZipReadError);
		const bomb = { ...entry(entries, "bomb.txt"), size: 1_000 };
		await expect(collect(streamZipEntry(blob, bomb, 4_096))).rejects.toThrow(
			/larger than it claims/,
		);
		const huge = { ...entry(entries, "a.pdf"), size: 2 ** 40 };
		await expect(collect(streamZipEntry(blob, huge, 4_096))).rejects.toThrow(/too large/);
	});
});
