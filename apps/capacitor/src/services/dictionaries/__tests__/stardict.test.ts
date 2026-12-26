// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dictzipReader, parseDictzip } from "../stardict/dictzip";
import { DictionaryError } from "../stardict/errors";
import { isUnreadableArchive, pickBundle } from "../stardict/files";
import { readIdx, readSyn } from "../stardict/idx";
import { parseIfo } from "../stardict/ifo";
import { lookupKey } from "../stardict/key";
import { readTar } from "../stardict/tar";
import { buildStardict, bytesOf, dictzip, tar } from "./stardict-fixture";

const encoder = new TextEncoder();

async function codeOf(run: () => unknown): Promise<string | null> {
	try {
		await run();
		return null;
	} catch (err) {
		if (err instanceof DictionaryError) return err.code;
		throw err;
	}
}

const all = <T>(gen: Generator<T[]>) => [...gen].flat();

describe("ifo", () => {
	it("reads the description and the language", async () => {
		const fixture = buildStardict({ words: [["a", "x"]], lang: "de-DE", name: "Wörter" });
		const ifo = parseIfo(await bytesOf(fixture.ifo));
		expect(ifo).toMatchObject({ bookName: "Wörter", wordCount: 1, lang: "de", idxOffsetBits: 32 });
	});

	it.each([
		["no magic line", "bookname=x\nwordcount=1\nidxfilesize=1\n", "NOT_STARDICT"],
		[
			"unknown version",
			"StarDict's dict ifo file\nversion=9\nbookname=x\nwordcount=1\nidxfilesize=1\n",
			"DESCRIPTION_DAMAGED",
		],
		[
			"no word count",
			"StarDict's dict ifo file\nversion=2.4.2\nbookname=x\nidxfilesize=1\n",
			"DESCRIPTION_DAMAGED",
		],
		[
			"64-bit offsets on 2.4.2",
			"StarDict's dict ifo file\nversion=2.4.2\nbookname=x\nwordcount=1\nidxfilesize=1\nidxoffsetbits=64\n",
			"DESCRIPTION_DAMAGED",
		],
		[
			"too many words",
			"StarDict's dict ifo file\nversion=2.4.2\nbookname=x\nwordcount=99999999\nidxfilesize=1\n",
			"TOO_MANY_WORDS",
		],
	])("refuses %s", async (_, text, code) => {
		expect(await codeOf(() => parseIfo(encoder.encode(text)))).toBe(code);
	});

	it("refuses bytes that are not UTF-8", async () => {
		expect(await codeOf(() => parseIfo(new Uint8Array([0xff, 0xfe, 0x00])))).toBe(
			"DESCRIPTION_DAMAGED",
		);
	});
});

describe("idx and syn", () => {
	const words: Array<[string, string]> = [
		["Apfel", "apple"],
		["Birne", "pear"],
		["Kirsche", "cherry"],
	];

	it.each([32, 64] as const)("reads %i-bit offsets in batches", async (bits) => {
		const fixture = buildStardict({ words, offsetBits: bits });
		const idx = await bytesOf(fixture.idx);
		const batches = [...readIdx(idx, { offsetBits: bits, wordCount: 3, dictSize: 15 }, 2)];
		expect(batches.map((b) => b.length)).toEqual([2, 1]);
		expect(batches.flat()).toEqual([
			{ word: "Apfel", offset: 0, size: 5 },
			{ word: "Birne", offset: 5, size: 4 },
			{ word: "Kirsche", offset: 9, size: 6 },
		]);
	});

	it("refuses a word count that differs from the description", async () => {
		const idx = await bytesOf(buildStardict({ words }).idx);
		expect(
			await codeOf(() => all(readIdx(idx, { offsetBits: 32, wordCount: 2, dictSize: 15 }))),
		).toBe("WORDLIST_MISMATCH");
		expect(
			await codeOf(() => all(readIdx(idx, { offsetBits: 32, wordCount: 4, dictSize: 15 }))),
		).toBe("WORDLIST_MISMATCH");
	});

	it("refuses an entry that points past the definitions", async () => {
		const idx = await bytesOf(buildStardict({ words }).idx);
		expect(
			await codeOf(() => all(readIdx(idx, { offsetBits: 32, wordCount: 3, dictSize: 14 }))),
		).toBe("OUTSIDE_DEFINITIONS");
	});

	it("refuses a truncated list, a word without its end and a word that is not UTF-8", async () => {
		const idx = await bytesOf(buildStardict({ words }).idx);
		const shape = { offsetBits: 32 as const, wordCount: 3, dictSize: 15 };
		expect(await codeOf(() => all(readIdx(idx.subarray(0, idx.byteLength - 3), shape)))).toBe(
			"WORDLIST_DAMAGED",
		);
		expect(await codeOf(() => all(readIdx(new Uint8Array(300).fill(65), shape)))).toBe(
			"WORD_UNREADABLE",
		);
		const bad = idx.slice();
		bad[0] = 0xff;
		expect(await codeOf(() => all(readIdx(bad, shape)))).toBe("WORD_UNREADABLE");
	});

	it("refuses one huge definition", async () => {
		const fixture = buildStardict({ words: [["a", "x".repeat(1024 * 1024 + 1)]] });
		const idx = await bytesOf(fixture.idx);
		expect(
			await codeOf(() =>
				all(readIdx(idx, { offsetBits: 32, wordCount: 1, dictSize: 2 * 1024 * 1024 })),
			),
		).toBe("ENTRY_TOO_LARGE");
	});

	it("reads synonyms and refuses one that names a missing headword", async () => {
		const fixture = buildStardict({
			words,
			synonyms: [
				["apple tree", 0],
				["cherries", 2],
			],
		});
		const syn = await bytesOf(fixture.syn as File);
		expect(all(readSyn(syn, { synWordCount: 2, wordCount: 3 }))).toEqual([
			{ word: "apple tree", index: 0 },
			{ word: "cherries", index: 2 },
		]);
		expect(await codeOf(() => all(readSyn(syn, { synWordCount: 2, wordCount: 2 })))).toBe(
			"WORDLIST_DAMAGED",
		);
	});
});

describe("lookup key", () => {
	it("folds case and width and drops edge punctuation", () => {
		expect(lookupKey("„Straße!“")).toBe("straße");
		expect(lookupKey("ＡＢＣ")).toBe("abc");
		expect(lookupKey("...")).toBe("...");
	});

	it("keeps a long run of punctuation inside a word without backtracking over it", () => {
		const inner = `a${"!".repeat(50_000)}b`;
		expect(lookupKey(`«${inner}»`)).toBe(inner);
	});
});

describe("dictzip", () => {
	const data = encoder.encode("Lorem ipsum dolor sit amet. ".repeat(400));
	const sourceOf = (file: Uint8Array) => ({
		size: file.byteLength,
		read: async (offset: number, length: number) => file.slice(offset, offset + length),
	});
	const parse = (file: Uint8Array) =>
		parseDictzip(file.subarray(0, 4096), file.byteLength, file.subarray(-8));

	it("reads ranges across chunk borders", async () => {
		const file = dictzip(data, 1000);
		const dz = parse(file);
		expect(dz?.chunkStarts.length).toBe(Math.ceil(data.byteLength / 1000) + 1);
		const reader = dictzipReader(sourceOf(file), dz as NonNullable<typeof dz>);
		expect(reader.size).toBe(data.byteLength);
		expect(await reader.read(990, 30)).toEqual(data.slice(990, 1020));
		expect(await reader.read(data.byteLength - 50, 50)).toEqual(data.slice(-50));
		expect(await codeOf(() => reader.read(data.byteLength - 10, 20))).toBe("OUTSIDE_DEFINITIONS");
	});

	it("takes a gzip without a chunk table as plain gzip", () => {
		const plain = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
		expect(parseDictzip(plain, 100, new Uint8Array(8))).toBeNull();
	});

	it("refuses a chunk table that does not fill the file", async () => {
		const file = dictzip(data, 1000);
		expect(
			await codeOf(() =>
				parseDictzip(file.subarray(0, 4096), file.byteLength + 64, file.subarray(-8)),
			),
		).toBe("DEFINITIONS_DAMAGED");
	});

	it("refuses a size in the trailer that the chunks cannot hold", async () => {
		const file = dictzip(data, 1000);
		const trailer = file.slice(-8);
		new DataView(trailer.buffer).setUint32(4, 2 ** 31, true);
		expect(await codeOf(() => parseDictzip(file.subarray(0, 4096), file.byteLength, trailer))).toBe(
			"TOO_LARGE",
		);
		new DataView(trailer.buffer).setUint32(4, 500, true);
		expect(await codeOf(() => parseDictzip(file.subarray(0, 4096), file.byteLength, trailer))).toBe(
			"DEFINITIONS_DAMAGED",
		);
	});

	it("refuses a damaged chunk when it is read", async () => {
		const file = dictzip(data, 1000);
		const dz = parse(file) as NonNullable<ReturnType<typeof parse>>;
		const start = dz.chunkStarts[1] as number;
		file.fill(0xff, start, start + 20);
		const reader = dictzipReader(sourceOf(file), dz);
		expect(await codeOf(() => reader.read(1000, 10))).toBe("DEFINITIONS_DAMAGED");
	});
});

describe("files", () => {
	const named = (...names: string[]) => names.map((name) => ({ name }));

	it("picks the parts that share the .ifo's name", () => {
		const bundle = pickBundle(
			named("de-en.ifo", "de-en.idx", "de-en.dict.dz", "other.dict", "de-en.syn"),
		);
		expect([bundle.ifo.name, bundle.idx.name, bundle.dict.name, bundle.syn?.name]).toEqual([
			"de-en.ifo",
			"de-en.idx",
			"de-en.dict.dz",
			"de-en.syn",
		]);
	});

	it("ignores macOS resource forks", () => {
		const bundle = pickBundle(named("d/a.ifo", "__MACOSX/d/._a.ifo", "d/a.idx", "d/a.dict"));
		expect(bundle.ifo.name).toBe("d/a.ifo");
	});

	it.each([
		[["readme.txt"], "NOT_STARDICT"],
		[["a.ifo", "a.idx"], "MISSING_FILES"],
		[["a.ifo", "b.ifo", "a.idx", "a.dict"], "MORE_THAN_ONE"],
		[["a.ifo", "b.idx", "c.idx", "a.dict"], "MORE_THAN_ONE"],
	])("refuses %j", async (names, code) => {
		expect(await codeOf(() => pickBundle(named(...names)))).toBe(code);
	});

	it("knows the archives it cannot unpack", () => {
		expect(isUnreadableArchive("dict.tar.bz2")).toBe(true);
		expect(isUnreadableArchive("dict.7z")).toBe(true);
		expect(isUnreadableArchive("dict.tar.gz")).toBe(false);
	});
});

describe("tar", () => {
	const stream = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();

	async function names(bytes: Uint8Array): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		await readTar(stream(bytes), (name) => {
			let text = "";
			out[name] = "";
			return (chunk) => {
				text += new TextDecoder().decode(chunk);
				out[name] = text;
			};
		});
		return out;
	}

	it("reads files, long names included", async () => {
		const long = `${"dir/".repeat(30)}a.ifo`;
		const files = await names(
			tar([
				{ name: "a.idx", bytes: encoder.encode("hello") },
				{ name: long, bytes: encoder.encode("x".repeat(700)) },
			]),
		);
		expect(files["a.idx"]).toBe("hello");
		expect(files[long]).toBe("x".repeat(700));
	});

	it("refuses a header with a wrong checksum and a cut-off archive", async () => {
		const bytes = tar([{ name: "a.idx", bytes: encoder.encode("hello") }]);
		const broken = bytes.slice();
		broken[0] = 0x41;
		expect(await codeOf(() => names(broken))).toBe("ARCHIVE_DAMAGED");
		expect(await codeOf(() => names(bytes.subarray(0, 600)))).toBe("ARCHIVE_DAMAGED");
	});

	it("refuses a size past 8 GiB", async () => {
		const bytes = tar([{ name: "a.idx", bytes: new Uint8Array(0) }]);
		bytes[124] = 0x80;
		let sum = 0;
		bytes.fill(0x20, 148, 156);
		for (let i = 0; i < 512; i++) sum += bytes[i] as number;
		bytes.set(encoder.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
		expect(await codeOf(() => names(bytes))).toBe("TOO_LARGE");
	});
});
