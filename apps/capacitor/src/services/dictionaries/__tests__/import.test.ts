// @vitest-environment node
import JSZip from "jszip";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import { memoryStore } from "./memory-store";
import { buildStardict, bytesOf, filesOf, gzip, setTarSize, tar } from "./stardict-fixture";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
	vacuumDb: async () => {
		vacuums++;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => {
		raw.exec("BEGIN");
		try {
			const result = await fn(db);
			raw.exec("COMMIT");
			return result;
		} catch (err) {
			raw.exec("ROLLBACK");
			throw err;
		}
	},
}));
afterAll(close);
let vacuums = 0;

const { importDictionary } = await import("../import");
const { getDictionaries } = await import("../../db/queries/dictionaries");
const { DictionaryError } = await import("../stardict/errors");

let store: ReturnType<typeof memoryStore>;
const plenty = async () => 10 * 1024 ** 3;
const run = (files: File[], extra: Partial<Parameters<typeof importDictionary>[1]> = {}) =>
	importDictionary(files, { store, freeBytes: plenty, ...extra });

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
	try {
		await promise;
		return null;
	} catch (err) {
		if (err instanceof DictionaryError) return err.code;
		throw err;
	}
}

const words: Array<[string, string]> = [
	["Apfel", "apple"],
	["Birne", "pear"],
	["„Kirsche“", "cherry"],
];

const wordRows = () =>
	raw.prepare("SELECT key, word, offset, size FROM dictionary_words ORDER BY offset, key").all();
const nothingKept = () => {
	expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionaries").get()).toEqual({ n: 0 });
	expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionary_words").get()).toEqual({ n: 0 });
	expect([...store.files.keys()]).toEqual([]);
};

beforeEach(() => {
	raw.exec("DELETE FROM dictionary_words; DELETE FROM dictionaries;");
	store = memoryStore();
});

describe("adding a dictionary", () => {
	it("adds loose files with name, language, word count and size, synonyms included", async () => {
		const fixture = buildStardict({
			name: "Obst",
			words,
			lang: "de",
			synonyms: [["Äpfel", 0]],
		});
		const progress: number[] = [];
		const added = await run(filesOf(fixture), { onProgress: (p) => progress.push(p.fraction) });

		const [row] = await getDictionaries();
		expect(row).toMatchObject({
			id: added.id,
			name: "Obst",
			sourceLang: "de",
			wordCount: 3,
			status: "ready",
		});
		expect(row?.bytes).toBe(
			fixture.dictBytes.byteLength + fixture.idx.size + (fixture.syn?.size ?? 0),
		);
		expect(wordRows()).toEqual([
			{ key: "apfel", word: "Apfel", offset: 0, size: 5 },
			{ key: "äpfel", word: "Äpfel", offset: 0, size: 5 },
			{ key: "birne", word: "Birne", offset: 5, size: 4 },
			{ key: "kirsche", word: "„Kirsche“", offset: 9, size: 6 },
		]);
		expect([...store.files.keys()]).toEqual([`${added.id}.dict`]);
		expect(progress.at(-1)).toBe(1);
	});

	it("keeps a dictzip compressed and reads its definitions", async () => {
		const many = Array.from({ length: 400 }, (_, i): [string, string] => [
			`word${i}`,
			`meaning number ${i}`,
		]);
		const fixture = buildStardict({ words: many, dictzipChunk: 1024, offsetBits: 64 });
		const added = await run(filesOf(fixture));
		expect([...store.files.keys()]).toEqual([`${added.id}.dict.dz`]);
		expect((await getDictionaries())[0]?.files).toMatchObject({ dictzip: true });
	});

	it("inflates a plain gzip .dict.gz once", async () => {
		const fixture = buildStardict({ words });
		const dictGz = new File([gzip(fixture.dictBytes)], "test.dict.gz");
		const added = await run([fixture.ifo, fixture.idx, dictGz]);
		expect([...store.files.keys()]).toEqual([`${added.id}.dict`]);
		expect(store.files.get(`${added.id}.dict`)).toEqual(fixture.dictBytes);
	});

	it("adds one from a zip and from a tar.gz", async () => {
		const fixture = buildStardict({ words, stem: "obst" });
		const zip = new JSZip();
		for (const file of filesOf(fixture)) zip.file(`obst/${file.name}`, await bytesOf(file));
		const zipped = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
		await run([new File([zipped as Uint8Array<ArrayBuffer>], "obst.zip")]);
		expect((await getDictionaries()).map((d) => d.wordCount)).toEqual([3]);
		expect(store.files.size).toBe(1);

		raw.exec("DELETE FROM dictionary_words; DELETE FROM dictionaries;");
		store = memoryStore();
		const entries = await Promise.all(
			filesOf(fixture).map(async (file) => ({
				name: `obst/${file.name}`,
				bytes: await bytesOf(file),
			})),
		);
		await run([new File([gzip(tar(entries))], "obst.tar.gz")]);
		expect((await getDictionaries()).map((d) => d.wordCount)).toEqual([3]);
		expect(store.files.size).toBe(1);
	});

	it("refuses the same dictionary twice", async () => {
		const fixture = buildStardict({ words });
		await run(filesOf(fixture));
		const files = [...store.files.keys()];
		expect(await codeOf(run(filesOf(fixture)))).toBe("ALREADY_ADDED");
		expect([...store.files.keys()]).toEqual(files);
	});
});

describe("refusals keep nothing", () => {
	it("refuses a .tar.bz2 and asks to unpack it", async () => {
		const promise = run([new File(["BZh9"], "dict.tar.bz2")]);
		await expect(promise).rejects.toThrow("Unpack the archive first and pick the files inside.");
		nothingKept();
	});

	it("refuses a word list that does not match its description", async () => {
		const fixture = buildStardict({ words });
		const other = buildStardict({ words: words.slice(0, 2) });
		expect(await codeOf(run([fixture.ifo, other.idx, fixture.dict]))).toBe("WORDLIST_MISMATCH");
		nothingKept();
	});

	it("refuses definitions shorter than the word list says", async () => {
		const fixture = buildStardict({ words });
		const short = new File([fixture.dictBytes.slice(0, 10)], "test.dict");
		expect(await codeOf(run([fixture.ifo, fixture.idx, short]))).toBe("OUTSIDE_DEFINITIONS");
		nothingKept();
	});

	it("refuses a damaged dictzip", async () => {
		const many = Array.from({ length: 200 }, (_, i): [string, string] => [`w${i}`, `meaning ${i}`]);
		const fixture = buildStardict({ words: many, dictzipChunk: 512 });
		const bytes = await bytesOf(fixture.dict);
		bytes.fill(0xff, bytes.byteLength - 40, bytes.byteLength - 10);
		const damaged = new File([bytes], "test.dict.dz");
		expect(await codeOf(run([fixture.ifo, fixture.idx, damaged]))).toBe("DEFINITIONS_DAMAGED");
		nothingKept();
	});

	it("refuses a damaged archive", async () => {
		expect(await codeOf(run([new File([new Uint8Array(4000).fill(7)], "d.zip")]))).toBe(
			"ARCHIVE_DAMAGED",
		);
		expect(await codeOf(run([new File([gzip(new Uint8Array(4000).fill(7))], "d.tar.gz")]))).toBe(
			"ARCHIVE_DAMAGED",
		);
		nothingKept();
	});

	it("refuses an archive member that claims more than it may hold", async () => {
		const fixture = buildStardict({ words });
		const entries = await Promise.all(
			filesOf(fixture).map(async (file) => ({ name: file.name, bytes: await bytesOf(file) })),
		);
		const archive = tar(entries);
		// The .idx header (the second entry) claims 200 MB; the walk must stop at the header.
		const at = 512 + Math.ceil(fixture.ifo.size / 512) * 512;
		setTarSize(archive.subarray(at, at + 512), 200 * 1024 * 1024);
		expect(await codeOf(run([new File([gzip(archive)], "big.tar.gz")]))).toBe("TOO_LARGE");
		nothingKept();
	});

	it("refuses a zip member over its own cap unread", async () => {
		const fixture = buildStardict({ words });
		const zip = new JSZip();
		const ifo = new Uint8Array(70 * 1024);
		ifo.set(await bytesOf(fixture.ifo));
		zip.file("test.ifo", ifo);
		for (const file of [fixture.idx, fixture.dict]) zip.file(file.name, await bytesOf(file));
		const zipped = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
		const archive = new File([zipped as Uint8Array<ArrayBuffer>], "big.zip");
		expect(await codeOf(run([archive]))).toBe("DESCRIPTION_DAMAGED");
		nothingKept();
	});

	it("refuses a picked file over its cap before reading it", async () => {
		const fixture = buildStardict({ words });
		Object.defineProperty(fixture.idx, "size", { value: 200 * 1024 * 1024 });
		expect(await codeOf(run(filesOf(fixture)))).toBe("TOO_LARGE");
		nothingKept();
	});

	it("reads an .idx.gz and refuses one that inflates past the word-list cap", async () => {
		const fixture = buildStardict({ words });
		const idxGz = new File([gzip(await bytesOf(fixture.idx))], "test.idx.gz");
		await run([fixture.ifo, idxGz, fixture.dict]);
		expect((await getDictionaries()).map((d) => d.wordCount)).toEqual([3]);

		raw.exec("DELETE FROM dictionary_words; DELETE FROM dictionaries;");
		store = memoryStore();
		const bomb = new File([gzip(new Uint8Array(129 * 1024 * 1024))], "test.idx.gz");
		expect(await codeOf(run([fixture.ifo, bomb, fixture.dict]))).toBe("TOO_LARGE");
		nothingKept();
	});

	it("refuses a word that folds to a key far longer than itself", async () => {
		const fixture = buildStardict({ words: [["\uFDFA".repeat(80), "long"]] });
		expect(await codeOf(run(filesOf(fixture)))).toBe("WORD_UNREADABLE");
		nothingKept();
	});

	it("measures the folded key in bytes, not characters", async () => {
		// 42 squared-katakana signs: 126 bytes fold to 252 characters, 756 bytes.
		const fixture = buildStardict({ words: [["\u3316".repeat(42), "long"]] });
		expect(await codeOf(run(filesOf(fixture)))).toBe("WORD_UNREADABLE");
		nothingKept();
	});

	it("measures the folded key in bytes, not characters", async () => {
		// 42 squared-katakana signs: 126 bytes fold to 252 characters, 756 bytes.
		const fixture = buildStardict({ words: [["\u3316".repeat(42), "long"]] });
		expect(await codeOf(run(filesOf(fixture)))).toBe("WORD_UNREADABLE");
		nothingKept();
	});

	it("removes definitions of a tar.gz that the bundle does not use", async () => {
		const fixture = buildStardict({ words, stem: "obst" });
		const entries = await Promise.all(
			filesOf(fixture).map(async (file) => ({ name: file.name, bytes: await bytesOf(file) })),
		);
		entries.push({ name: "extra/other.dict", bytes: new Uint8Array(100) });
		const added = await run([new File([gzip(tar(entries))], "obst.tar.gz")]);
		expect([...store.files.keys()]).toEqual([`${added.id}.dict`]);
	});

	it("stops on cancel while a tar is copied and removes the part written", async () => {
		const many = Array.from({ length: 3000 }, (_, i): [string, string] => [
			`w${i}`,
			`m${i}`.padEnd(500, "."),
		]);
		const fixture = buildStardict({ words: many });
		const entries = await Promise.all(
			[fixture.ifo, fixture.idx, fixture.dict].map(async (file) => ({
				name: file.name,
				bytes: await bytesOf(file),
			})),
		);
		const bytes = tar(entries);
		const archive = new File([bytes], "big.tar");
		// Read in slices as a device does, so the abort lands with the definitions part open.
		Object.defineProperty(archive, "stream", {
			value: () => {
				let at = 0;
				return new ReadableStream<Uint8Array>({
					pull(controller) {
						if (at >= bytes.byteLength) return controller.close();
						controller.enqueue(bytes.slice(at, at + 64 * 1024));
						at += 64 * 1024;
					},
				});
			},
		});
		const controller = new AbortController();
		const promise = run([archive], {
			signal: controller.signal,
			onProgress: (p) => {
				// Past half the file the walk is inside the definitions, with a part open.
				if (p.phase === "copying" && p.fraction > 0.5) controller.abort();
			},
		});
		expect(await codeOf(promise)).toBe("CANCELLED");
		nothingKept();
	});

	it("stops on cancel while a tar skips a member it does not need (LESE-412.5)", async () => {
		const fixture = buildStardict({ words });
		const entries = await Promise.all(
			filesOf(fixture).map(async (file) => ({ name: file.name, bytes: await bytesOf(file) })),
		);
		entries.unshift({ name: "scans/cover.bin", bytes: new Uint8Array(4 * 1024 * 1024) });
		const bytes = tar(entries);
		const archive = new File([bytes], "big.tar");
		let read = 0;
		Object.defineProperty(archive, "stream", {
			value: () =>
				new ReadableStream<Uint8Array>({
					pull(controller) {
						if (read >= bytes.byteLength) return controller.close();
						controller.enqueue(bytes.slice(read, read + 64 * 1024));
						read += 64 * 1024;
					},
				}),
		});
		const controller = new AbortController();
		const promise = run([archive], {
			signal: controller.signal,
			onProgress: (p) => {
				if (p.phase === "copying" && p.fraction > 0.1) controller.abort();
			},
		});
		expect(await codeOf(promise)).toBe("CANCELLED");
		expect(read).toBeLessThan(bytes.byteLength / 2);
		nothingKept();
	});

	it("refuses too little free space before anything is written", async () => {
		const fixture = buildStardict({ words });
		const promise = run(filesOf(fixture), { freeBytes: async () => 10 });
		await expect(promise).rejects.toThrow(
			/Not enough free space: this dictionary needs about .+, 10 B are free\./,
		);
		expect(store.writes).toBe(0);
		nothingKept();
	});

	it("refuses, once the word counts are read, too little space for the words", async () => {
		const many = Array.from({ length: 1000 }, (_, i): [string, string] => [`w${i}`, "m"]);
		const free = [10 * 1024 ** 2, 30_000];
		const promise = run(filesOf(buildStardict({ words: many })), {
			freeBytes: async () => free.shift() ?? null,
		});
		expect(await codeOf(promise)).toBe("NOT_ENOUGH_SPACE");
		nothingKept();
	});

	it("stops on cancel and removes what was written", async () => {
		const many = Array.from({ length: 12000 }, (_, i): [string, string] => [`w${i}`, `m${i}`]);
		const fixture = buildStardict({ words: many });
		const controller = new AbortController();
		const promise = run(filesOf(fixture), {
			signal: controller.signal,
			onProgress: (p) => {
				if (p.phase === "words") controller.abort();
			},
		});
		vacuums = 0;
		expect(await codeOf(promise)).toBe("CANCELLED");
		nothingKept();
		expect(vacuums).toBe(1);
	});

	it("gives up after the time limit", async () => {
		const fixture = buildStardict({ words });
		let clock = 0;
		const promise = run(filesOf(fixture), { now: () => (clock += 4 * 60 * 1000) });
		expect(await codeOf(promise)).toBe("TIMEOUT");
		nothingKept();
	});
});
