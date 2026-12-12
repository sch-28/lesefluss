// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { BytesAnswer } from "../connector-http";
import { checkedRange, fingerprintRemoteFile, openStreamedFile, sniffFormat } from "../remote-file";
import type { ReadBytesOptions, StorageFile, StorageSource } from "../storage-source";

const MB = 1024 * 1024;

const answer = (over: Partial<BytesAnswer>): BytesAnswer => ({
	status: 206,
	contentRange: "bytes 0-9/100",
	bytes: new Uint8Array(10),
	overflow: false,
	body: "",
	...over,
});

const pdf = (size: number) => {
	const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 7) % 251);
	bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
	return bytes;
};

/** A storage that answers ranges from `bytes`, recording what was asked; `whole` sends the whole file like a server without ranges. */
function storage(bytes: Uint8Array, { whole = false, claimedTotal = bytes.byteLength } = {}) {
	const asked: Array<{ offset: number; length: number }> = [];
	const source = {
		kind: "s3",
		async readBytes(_href: string, { range }: ReadBytesOptions) {
			if (!range) throw new Error("no range");
			asked.push(range);
			if (whole) return answer({ status: 200, contentRange: null, bytes });
			const end = Math.min(range.offset + range.length, bytes.byteLength) - 1;
			return answer({
				contentRange: `bytes ${range.offset}-${end}/${claimedTotal}`,
				bytes: bytes.slice(range.offset, end + 1),
			});
		},
	} as unknown as StorageSource;
	return { source, asked };
}

const FILE: StorageFile = {
	kind: "file",
	key: "a.pdf",
	name: "a.pdf",
	size: null,
	sourcePath: "a.pdf",
	href: "a.pdf",
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a ranged answer is checked, never trusted", () => {
	it("takes exactly the range asked for", () => {
		expect(checkedRange(answer({}), 0, 10, null)).toMatchObject({ total: 100 });
		expect(
			checkedRange(answer({ contentRange: "bytes 90-99/100" }), 90, 50, 100).bytes.byteLength,
		).toBe(10);
	});

	it.each([
		["another start", { contentRange: "bytes 1-10/100" }],
		["a shorter end", { contentRange: "bytes 0-8/100" }],
		["no Content-Range", { contentRange: null }],
		["a malformed Content-Range", { contentRange: "bytes */100" }],
		["a total of zero", { contentRange: "bytes 0-9/0" }],
		["a body longer than its range", { bytes: new Uint8Array(11) }],
		["a body shorter than its range", { bytes: new Uint8Array(9) }],
		["a body cut at the cap", { overflow: true }],
		["a status other than 206", { status: 204 }],
	])("refuses %s", (_, over) => {
		expect(() => checkedRange(answer(over), 0, 10, null)).toThrow("SOURCE_BAD_ANSWER");
	});

	it("refuses a total that changed since the first part", () => {
		expect(() => checkedRange(answer({}), 0, 10, 200)).toThrow("SOURCE_BAD_ANSWER");
	});

	it("names a whole file sent instead of a range", () => {
		expect(() => checkedRange(answer({ status: 200 }), 0, 10, null)).toThrow("SOURCE_NO_RANGES");
	});
});

describe("a file's format by its first bytes", () => {
	const enc = (text: string) => new TextEncoder().encode(text);
	it("knows a PDF, a RAR and a ZIP", () => {
		expect(sniffFormat(enc("%PDF-1.4"), "x")).toBe("pdf");
		expect(sniffFormat(enc("Rar!\x1a\x07\x00"), "x.cbz")).toBe("cbr");
		expect(sniffFormat(enc("PK\x03\x04rest"), "x")).toBe("cbz");
		expect(sniffFormat(enc("hello"), "x.pdf")).toBeNull();
	});

	it("tells a zipped FB2 by its first entry's name", () => {
		const head = `PK\x03\x04${"\0".repeat(22)}\x08\0\0\0book.fb2<?xml`;
		expect(sniffFormat(new TextEncoder().encode(head), "book.zip")).toBe("fbz");
	});

	it("tells an EPUB by its mimetype entry", () => {
		const head = `PK\x03\x04${"\0".repeat(26)}mimetypeapplication/epub+zip`;
		expect(sniffFormat(new TextEncoder().encode(head), "book.zip")).toBe("epub");
	});
});

describe("a file streamed from the user's storage", () => {
	it("reads only what is asked and the parts ahead, not the whole file", async () => {
		const bytes = pdf(4 * MB);
		const { source, asked } = storage(bytes);
		const streamed = await openStreamedFile(source, FILE);
		expect(streamed.format).toBe("pdf");
		const part = await streamed.bytes.read(2 * MB, 100);
		expect(part).toEqual(bytes.slice(2 * MB, 2 * MB + 100));
		await settle();
		const fetched = asked.reduce((sum, r) => sum + r.length, 0);
		expect(fetched).toBeLessThan(bytes.byteLength);
		expect(asked.some((r) => r.offset > 2 * MB)).toBe(true);
	});

	it("refuses a file past the import limit before reading past its first part", async () => {
		const { source, asked } = storage(pdf(64 * 1024), { claimedTotal: 600 * MB });
		await expect(openStreamedFile(source, FILE)).rejects.toThrow("IMPORT_TOO_LARGE");
		expect(asked).toHaveLength(1);
	});

	it("opens a comic past the page-file cap, since a streamed comic is kept nowhere (LESE-366)", async () => {
		const zip = new Uint8Array(64 * 1024);
		zip.set([0x50, 0x4b, 0x03, 0x04]);
		const comic: StorageFile = { ...FILE, key: "a.cbz", name: "a.cbz", href: "a.cbz" };
		const { source } = storage(zip, { claimedTotal: 2400 * MB });
		expect((await openStreamedFile(source, comic)).format).toBe("cbz");
		const absurd = storage(zip, { claimedTotal: 2 ** 50 });
		await expect(openStreamedFile(absurd.source, comic)).rejects.toThrow("IMPORT_TOO_LARGE");
	});

	it("never checks a file whose size is past every import limit (LESE-270.5)", async () => {
		const { source, asked } = storage(pdf(64 * 1024), { claimedTotal: 50_000 * MB });
		await expect(fingerprintRemoteFile(source, FILE)).rejects.toThrow("IMPORT_TOO_LARGE");
		expect(asked).toHaveLength(1);
	});

	it("downloads a zipped FB2 instead of streaming it", async () => {
		const zip = new Uint8Array(64 * 1024);
		zip.set(new TextEncoder().encode(`PK\x03\x04${"\0".repeat(22)}\x08\0\0\0book.fb2`));
		const book: StorageFile = { ...FILE, key: "a.fbz", name: "a.fbz", href: "a.fbz" };
		await expect(openStreamedFile(storage(zip).source, book)).rejects.toThrow("STREAM_TEXT_BOOK");
	});

	it("refuses a storage that sends whole files, and a CBR, before reading on", async () => {
		const whole = storage(pdf(1024), { whole: true });
		await expect(openStreamedFile(whole.source, FILE)).rejects.toThrow("SOURCE_NO_RANGES");
		expect(whole.asked).toHaveLength(1);
		const rar = new Uint8Array(1024);
		rar.set(new TextEncoder().encode("Rar!\x1a\x07\x00"));
		await expect(openStreamedFile(storage(rar).source, FILE)).rejects.toThrow(
			"STREAM_KEEP_OFFLINE",
		);
	});

	it("stops with an error when a later part comes back wrong", async () => {
		const bytes = pdf(2 * MB);
		const { source } = storage(bytes);
		const streamed = await openStreamedFile(source, FILE);
		(source as { readBytes: unknown }).readBytes = async () => answer({ status: 200 });
		await expect(streamed.bytes.read(MB, 10)).rejects.toThrow("SOURCE_NO_RANGES");
	});

	it("gives the fingerprint once every byte was read, in any order", async () => {
		const bytes = pdf(3 * MB + 17);
		const { source } = storage(bytes);
		const prints: string[] = [];
		const streamed = await openStreamedFile(source, FILE, {
			onFingerprint: (sha) => prints.push(sha),
		});
		await streamed.bytes.read(2 * MB, MB + 17);
		expect(prints).toEqual([]);
		await streamed.bytes.read(0, 2 * MB);
		await settle();
		expect(prints).toEqual([createHash("sha256").update(bytes).digest("hex")]);
	});

	it("gives no fingerprint when only part of the file was read", async () => {
		const bytes = pdf(32 * MB);
		const { source } = storage(bytes);
		const prints: string[] = [];
		const streamed = await openStreamedFile(source, FILE, {
			onFingerprint: (sha) => prints.push(sha),
		});
		await streamed.bytes.read(0, MB);
		await settle();
		expect(prints).toEqual([]);
	});
});
