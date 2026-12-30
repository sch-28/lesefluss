import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import type { PdfByteSource } from "../../pdf/range";
import { ImportLimitError } from "../import-limits";
import {
	inflateStream,
	readZipDirectory,
	readZipEntry,
	streamZipEntry,
	type ZipEntry,
} from "../zip";

const sourceOf = (bytes: Uint8Array, cut = 0): PdfByteSource => ({
	size: bytes.byteLength,
	read: async (offset, length) =>
		bytes.slice(offset, Math.min(offset + length, bytes.byteLength - cut)),
});

let seed = 7;
const content = new Uint8Array(1024 * 1024 + 4097).map(() => {
	seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
	return seed >>> 24;
});

// toEqual walks a megabyte byte by byte and takes seconds, enough to time out on CI.
const isContent = (bytes: Uint8Array) =>
	Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(content);

async function zipOf(compression: "STORE" | "DEFLATE") {
	const zip = new JSZip();
	zip.file("big.bin", content);
	const bytes = await zip.generateAsync({ type: "uint8array", compression });
	const [entry] = await readZipDirectory(sourceOf(bytes));
	return { bytes, entry: entry as ZipEntry };
}

async function drain(chunks: AsyncGenerator<Uint8Array>): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	for await (const chunk of chunks) parts.push(chunk);
	const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}

describe("streamZipEntry", () => {
	it.each([
		"STORE",
		"DEFLATE",
	] as const)("yields a %s entry whole over several reads", async (c) => {
		const { bytes, entry } = await zipOf(c);
		expect(isContent(await drain(streamZipEntry(sourceOf(bytes), entry, 8 * 1024 * 1024)))).toBe(
			true,
		);
	});

	it("refuses an entry over its own cap before reading", async () => {
		const { bytes, entry } = await zipOf("DEFLATE");
		await expect(drain(streamZipEntry(sourceOf(bytes), entry, 512 * 1024))).rejects.toBeInstanceOf(
			ImportLimitError,
		);
	});

	it("calls an entry that inflates past its declared size damaged", async () => {
		const { bytes, entry } = await zipOf("DEFLATE");
		const lying = { ...entry, size: entry.size - 1000 };
		await expect(drain(streamZipEntry(sourceOf(bytes), lying, 8 * 1024 * 1024))).rejects.toThrow(
			"COMIC_DAMAGED",
		);
	});

	it("calls an entry that ends before its declared size damaged", async () => {
		const { bytes, entry } = await zipOf("DEFLATE");
		const lying = { ...entry, size: entry.size + 1000 };
		await expect(drain(streamZipEntry(sourceOf(bytes), lying, 8 * 1024 * 1024))).rejects.toThrow(
			"COMIC_DAMAGED",
		);
	});

	it("calls a source that reads short damaged", async () => {
		const { bytes, entry } = await zipOf("STORE");
		const short = sourceOf(bytes, bytes.byteLength - entry.compressedSize);
		await expect(drain(streamZipEntry(short, entry, 8 * 1024 * 1024))).rejects.toThrow(
			"COMIC_DAMAGED",
		);
	});
});

describe("readZipEntry maxBytes", () => {
	it("replaces the per-entry cap", async () => {
		const { bytes, entry } = await zipOf("DEFLATE");
		await expect(readZipEntry(sourceOf(bytes), entry, undefined, 1024)).rejects.toBeInstanceOf(
			ImportLimitError,
		);
		expect(isContent(await readZipEntry(sourceOf(bytes), entry, undefined, 8 * 1024 * 1024))).toBe(
			true,
		);
	});
});

describe("inflateStream", () => {
	it("feeds the decoder small slices, since Chromium inflates a whole chunk at once", async () => {
		const fed: number[] = [];
		vi.stubGlobal(
			"DecompressionStream",
			class extends TransformStream<Uint8Array, Uint8Array> {
				constructor() {
					super({
						transform(chunk, controller) {
							fed.push(chunk.byteLength);
							controller.enqueue(chunk);
						},
					});
				}
			},
		);
		try {
			const out = new Uint8Array(
				await new Response(inflateStream(new Blob([content]).stream(), "gzip")).arrayBuffer(),
			);
			expect(isContent(out)).toBe(true);
			expect(Math.max(...fed)).toBe(16 * 1024);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
