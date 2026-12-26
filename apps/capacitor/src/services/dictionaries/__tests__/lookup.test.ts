// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import { memoryStore } from "./memory-store";
import { buildStardict, type FixtureOptions, filesOf } from "./stardict-fixture";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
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

const { importDictionary } = await import("../import");
const { getDictionaries } = await import("../../db/queries/dictionaries");
const { lookupOffline, lookupKeys } = await import("../lookup");
const { DEFAULT_LOOKUP_ORDER, orderedSources, sourcesForBook } = await import("../order");

const importedForBook = (rows: Awaited<ReturnType<typeof getDictionaries>>, lang: string | null) =>
	sourcesForBook(orderedSources(rows, DEFAULT_LOOKUP_ORDER), lang).flatMap((s) =>
		s.kind === "imported" ? [s.dictionary.name] : [],
	);

let store: ReturnType<typeof memoryStore>;

async function add(options: FixtureOptions) {
	await importDictionary(filesOf(buildStardict(options)), {
		store,
		freeBytes: async () => 10 * 1024 ** 3,
	});
}

async function look(word: string, lang: string | null = "de") {
	const results = await lookupOffline(word, await getDictionaries(), store, lang);
	return results.map((r) => ({
		failed: r.failed,
		entries: r.entries.map((e) => ({
			headword: e.headword,
			stemmed: e.stemmed,
			text: e.parts.map((p) => p.text).join(" | "),
		})),
	}));
}

const fruit: FixtureOptions = {
	name: "Obst",
	words: [
		["Apfel", "apple"],
		["Birne", "pear"],
		["„Kirsche“", "cherry"],
	],
	synonyms: [["Äpfel", 0]],
};

beforeEach(() => {
	raw.exec("DELETE FROM dictionary_words; DELETE FROM dictionaries;");
	store = memoryStore();
});

describe("looking a word up offline", () => {
	it("finds a word whatever its case and the punctuation around it", async () => {
		await add(fruit);
		for (const word of ["Apfel", "APFEL", "apfel,", "«Apfel»", "“apfel”."]) {
			expect(await look(word)).toEqual([
				{ failed: false, entries: [{ headword: "Apfel", stemmed: false, text: "apple" }] },
			]);
		}
		expect((await look("Kirsche!"))[0]?.entries[0]?.text).toBe("cherry");
	});

	it("finds a listed synonym's entry", async () => {
		await add(fruit);
		expect(await look("Äpfel")).toEqual([
			{ failed: false, entries: [{ headword: "Äpfel", stemmed: false, text: "apple" }] },
		]);
	});

	it("says nothing is there for a word the dictionary lacks", async () => {
		await add(fruit);
		expect(await look("Pflaume")).toEqual([{ failed: false, entries: [] }]);
	});

	it("reads a definition out of a dictzip by its chunks", async () => {
		const words = Array.from({ length: 300 }, (_, i): [string, string] => [
			`word${i}`,
			`meaning number ${i}`,
		]);
		await add({ words, dictzipChunk: 512 });
		expect((await look("word250"))[0]?.entries[0]?.text).toBe("meaning number 250");
		expect((await look("word3"))[0]?.entries[0]?.text).toBe("meaning number 3");
	});

	it("tries an English word without its plain ending, only in an English book", async () => {
		await add({ words: [["walk", "to go on foot"]] });
		expect(await look("Walked", "en")).toEqual([
			{ failed: false, entries: [{ headword: "walk", stemmed: true, text: "to go on foot" }] },
		]);
		expect(await look("walking", "en-GB")).toMatchObject([{ entries: [{ stemmed: true }] }]);
		expect(await look("walked", "de")).toEqual([{ failed: false, entries: [] }]);
	});

	it("drops a plain -s before -es, so a word ending in e finds itself", async () => {
		await add({
			words: [
				["rat", "a rodent"],
				["rate", "a measure"],
				["box", "a container"],
			],
		});
		expect((await look("rates", "en"))[0]?.entries).toMatchObject([{ headword: "rate" }]);
		expect((await look("boxes", "en"))[0]?.entries).toMatchObject([{ headword: "box" }]);
	});

	it("prefers the exact word over its stem", async () => {
		await add({
			words: [
				["news", "information"],
				["new", "not old"],
			],
		});
		expect((await look("news", "en"))[0]?.entries).toEqual([
			{ headword: "news", stemmed: false, text: "information" },
		]);
	});

	it("splits typed definitions and keeps HTML for the drawer to clean", async () => {
		const enc = new TextEncoder();
		await add({
			words: [["Haus", ""]],
			sameTypeSequence: "th",
			rawDefinitions: [new Uint8Array([...enc.encode("haʊs"), 0, ...enc.encode("<b>house</b>")])],
		});
		const [result] = await lookupOffline("haus", await getDictionaries(), store, "de");
		expect(result?.entries[0]?.parts).toEqual([
			{ kind: "text", text: "haʊs" },
			{ kind: "markup", format: "html", text: "<b>house</b>" },
		]);
	});

	it("keeps the other dictionaries' entries when one file cannot be read", async () => {
		await add(fruit);
		await add({ name: "Fruit", words: [["Apfel", "apple tree fruit"]] });
		const [broken] = await getDictionaries();
		store.files.delete(broken?.files.dict as string);
		expect(await look("Apfel")).toEqual([
			{ failed: true, entries: [] },
			{ failed: false, entries: [{ headword: "Apfel", stemmed: false, text: "apple tree fruit" }] },
		]);
	});

	it("asks no disabled dictionary", async () => {
		await add(fruit);
		raw.exec("UPDATE dictionaries SET enabled = 0");
		const all = await getDictionaries();
		expect(importedForBook(all, "de")).toEqual([]);
		expect(await lookupOffline("Apfel", all, store, "de")).toEqual([
			{ dictionaryId: all[0]?.id, entries: [], failed: false },
		]);
	});
});

describe("sourcesForBook", () => {
	it("puts the book's language and language-less dictionaries first, each in the user's order", async () => {
		await add({ name: "En", lang: "en", words: [["a", "a"]] });
		await add({ name: "Any", words: [["b", "b"]] });
		await add({ name: "De", lang: "de", words: [["c", "c"]] });
		const rows = await getDictionaries();
		const order = (lang: string | null) => importedForBook(rows, lang);
		expect(order("de-AT")).toEqual(["Any", "De", "En"]);
		expect(order(null)).toEqual(["En", "Any", "De"]);
	});
});

describe("lookupKeys", () => {
	it("folds the word and adds English stems only for English", () => {
		expect(lookupKeys("Boxes", "en")).toEqual(["boxes", "boxe", "box"]);
		expect(lookupKeys("John's", "en")).toEqual(["john's", "john"]);
		expect(lookupKeys("Boxes", "de")).toEqual(["boxes"]);
		expect(lookupKeys("is", "en")).toEqual(["is"]);
	});
});
