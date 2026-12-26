// @vitest-environment node
import { WordIndex, wordPos } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFtsTestDb } from "./fts-test-db";

let h: Awaited<ReturnType<typeof createFtsTestDb>>;
vi.mock("../../db", () => ({
	get db() {
		return h.db;
	},
	writeTransaction: <T>(fn: (tx: typeof h.db) => Promise<T>) => h.writeTransaction(fn),
	activeDriver: () => null,
}));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const { TextIndex } = await import("../text-index");
const { searchText, OVERVIEW_PER_BOOK } = await import("../text-search");
const { ftsMatch } = await import("../fts-query");
const { wordAtChar, textPlace } = await import("../text-place");
const { markTokens, snippetAround, SNIPPET_CHARS } = await import("../text-marks");
const { findInText } = await import("../find-in-text");
const { dropIndex } = await import("../text-index-store");
const { readLongText, LONG_TEXT_CHUNK } = await import("../../db/long-text");
const { bookContent } = await import("../../db/schema");
const books = await import("../../db/queries/books");

function bookRow(id: string) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "txt",
		size: 1,
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
	};
}

async function library(texts: Record<string, string>) {
	for (const [id, text] of Object.entries(texts)) await books.addBookWithContent(bookRow(id), text);
	const index = new TextIndex({
		storageKind: () => "native",
		readEnabled: async () => true,
		writeEnabled: async () => {},
		readText: (id) =>
			readLongText(books.longText, bookContent, bookContent.content, bookContent.bookId, id),
		pause: async () => {},
	});
	await index.start();
	await index.idle();
}

async function hitBooks(query: string): Promise<string[]> {
	const group = await searchText(query);
	return [...new Set(group?.items.map((r) => r.bookId))].sort() as string[];
}

const marked = (r: { title: { text: string; matches: [number, number][] } }) =>
	r.title.matches.map(([s, e]) => r.title.text.slice(s, e));

beforeEach(async () => {
	h = await createFtsTestDb();
});
afterEach(() => h.close());

describe("ftsMatch", () => {
	it("quotes every word and prefixes only the last", () => {
		expect(ftsMatch(' spice "must" flow ')).toBe('"spice" """must""" "flow"*');
		expect(ftsMatch("- ( ) * ^")).toBeNull();
		expect(
			ftsMatch(Array.from({ length: 20 }, (_, i) => `w${i}`).join(" "))?.split(" "),
		).toHaveLength(12);
	});
});

describe("markTokens and snippetAround", () => {
	const words = (m: { text: string; matches: [number, number][] }) =>
		m.matches.map(([a, b]) => m.text.slice(a, b));

	it("marks whole words, accents and case ignored, the last word to its end", () => {
		const m = markTokens("Über Übermut ÜBER-all, Mut über", ["uber", "mu"]);
		expect(words(m)).toEqual(["Über", "ÜBER", "Mut", "über"]);
		expect(words(markTokens("Café caféine", ["cafe"]))).toEqual(["Café", "caféine"]);
	});

	it("keeps the match in the line when no space is near it", () => {
		const text = `序 ${"あ".repeat(600)}、東京タワー`;
		expect(words(snippetAround(markTokens(text, ["東京"])))).toEqual(["東京タワー"]);
	});

	it("cuts a line around the first match without splitting an emoji", () => {
		const text = `${"😀".repeat(60)} target ${"🎈".repeat(200)}`;
		const snippet = snippetAround(markTokens(text, ["target"]));
		expect(words(snippet)).toEqual(["target"]);
		expect(snippet.text.startsWith("…")).toBe(true);
		expect(snippet.text.length).toBeLessThanOrEqual(SNIPPET_CHARS + 1);
		expect(snippet.text).not.toMatch(
			/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
		);
	});
});

describe("searchText", () => {
	it("finds passages holding every word, the last as a prefix, best first", async () => {
		await library({
			a1: "The spice must flow across the desert of the long dune sea, far and wide.",
			a2: "Spice spice spice.",
			a3: "Only the desert here.",
		});
		const group = await searchText("spic");
		expect(group?.items.map((r) => r.bookId)).toEqual(["a2", "a1"]);
		expect(await hitBooks("desert spice")).toEqual(["a1"]);
		expect(marked(group?.items[1] ?? { title: { text: "", matches: [] } })).toEqual(["spice"]);
	});

	it("searches operators, quotes, brackets and long input as plain words and never widens", async () => {
		await library({ a1: "alpha beta gamma", a2: "delta only" });
		const hostile = [
			"alpha OR delta",
			"alpha NOT beta",
			"delta AND",
			"NEAR(alpha delta)",
			'text:delta "alpha',
			"(alpha) -delta",
			"alpha* ^delta",
			'"""',
			"{text}: delta",
			"alpha\u0000delta",
			"x".repeat(5000),
			`alpha ${"( ".repeat(2500)}`,
		];
		for (const query of hostile) {
			const found = await hitBooks(query);
			expect(found.every((id) => id === "a1") || found.every((id) => id === "a2")).toBe(true);
			expect(found.length).toBeLessThanOrEqual(1);
		}
		expect(await hitBooks("alpha OR delta")).toEqual([]);
		expect(await hitBooks("(alpha) beta")).toEqual(["a1"]);
	});

	it("lists a book once in the overview and counts the rest (LESE-413.9)", async () => {
		const passage = `${"word ".repeat(380)}needle `;
		await library({ a1: passage.repeat(5), a2: "one needle" });
		const group = await searchText("needle");
		expect(group?.count).toBe(6);
		const ofA1 = group?.overview?.filter((r) => r.bookId === "a1") ?? [];
		expect(ofA1).toHaveLength(OVERVIEW_PER_BOOK);
		expect(ofA1.map((r) => r.more)).toEqual([4]);
		expect(group?.overview?.some((r) => r.bookId === "a2")).toBe(true);
	});

	it("lists the full Text list by book, then in text order, not in rank order (LESE-416.1)", async () => {
		const gap = "word ".repeat(380);
		await library({
			a1: `${gap}needle ${gap}needle needle needle ${gap}`,
			a2: `${gap}needle needle needle needle ${gap}needle ${gap}`,
		});
		const group = await searchText("needle");
		const items = group?.items ?? [];
		expect(items.map((r) => r.bookId)).toEqual(["a2", "a2", "a1", "a1"]);
		for (const id of ["a1", "a2"]) {
			const chars = items.filter((r) => r.bookId === id).map((r) => r.char ?? 0);
			expect(chars).toEqual([...chars].sort((x, y) => x - y));
		}
	});

	it("shows as a book's example the first hit at or after the reader's place, else its first (LESE-414.3)", async () => {
		const passage = `${"word ".repeat(380)}needle `;
		const text = passage.repeat(5);
		const needles = [...text.matchAll(/needle/g)].map((m) => m.index);
		await books.addBookWithContent(
			{ ...bookRow("mid"), wordPosition: wordPos(2 * 381 + 10) },
			text,
		);
		await books.addBookWithContent({ ...bookRow("end"), wordPosition: wordPos(5 * 381) }, text);
		await books.addBookWithContent(bookRow("new"), text);
		const umlauts = `${"Größe ".repeat(380)}needle `.repeat(5);
		const umlautNeedles = [...umlauts.matchAll(/needle/g)].map((m) => m.index);
		await books.addBookWithContent(
			{ ...bookRow("de"), wordPosition: wordPos(3 * 381 - 20) },
			umlauts,
		);
		await library({});
		const group = await searchText("needle");
		const example = (id: string) => group?.overview?.find((r) => r.bookId === id);
		expect(example("de")?.char).toBe(umlautNeedles[2]);
		expect(example("mid")?.char).toBe(needles[2]);
		expect(example("mid")?.more).toBe(4);
		expect(example("end")?.char).toBe(needles[0]);
		expect(example("new")?.char).toBe(needles[0]);
	});

	it("points at the matched word through umlauts, emoji and long texts", async () => {
		const filler = "lorem ipsum dolor ".repeat(Math.ceil((LONG_TEXT_CHUNK + 20_000) / 18));
		const texts = {
			e1: "😀 Öl ist teuer. 😀😀 Wir fliegen über den Wolken 🎈 weiter.",
			e2: `🎈 ${filler} Zielwört am Ende.`,
			p1: `${filler} Zielwört am Ende.`,
		};
		await library(texts);
		for (const [id, word, query] of [
			["e1", "über", "UBER"],
			["e2", "Zielwört", "zielwort"],
			["p1", "Zielwört", "zielwört"],
		] as const) {
			const group = await searchText(query);
			const hit = group?.items.find((r) => r.bookId === id);
			const text = texts[id];
			expect(hit?.char).toBe(text.indexOf(word));
			expect(marked(hit ?? { title: { text: "", matches: [] } })).toEqual([word]);
			const index = WordIndex.build(text);
			const at = wordAtChar(index, hit?.char ?? -1);
			expect(index.wordAt(at as never).word).toMatch(new RegExp(`^${word}`));
		}
	});

	it("scans a book's whole text for emoji once per indexed text, not on every query", async () => {
		await library({ e1: "😀 Öl ist teuer, über den Wolken.", p1: "Öl ist teuer, über alles." });
		const values = vi.spyOn(h.db, "values");
		const scans = () =>
			values.mock.calls.filter((call) => JSON.stringify(call[0]).includes("GLOB")).length;
		await searchText("teuer");
		expect(scans()).toBe(2);
		await searchText("teuer");
		await searchText("wolken");
		expect(scans()).toBe(2);
		values.mockRestore();
	});

	it("places a hit by the book's current text after a revision", async () => {
		await library({ a1: "one two three four" });
		expect((await textPlace("a1", 8))?.word).toBe(2);
		h.query("UPDATE book_content SET content = ?, word_index = NULL WHERE book_id = 'a1'", [
			"a b c d e f g h one two three four",
		]);
		h.query("UPDATE books SET content_rev = content_rev + 1 WHERE id = 'a1'");
		expect((await textPlace("a1", 8))?.word).toBe(4);
	});

	it("leaves out deleted books and books whose text changed since indexing", async () => {
		await library({ a1: "shared word", a2: "shared word" });
		h.query("UPDATE books SET deleted = 1 WHERE id = 'a1'");
		h.query("UPDATE book_content SET content = 'other shared text' WHERE book_id = 'a2'");
		h.query("UPDATE books SET content_rev = content_rev + 1 WHERE id = 'a2'");
		expect(await searchText("shared")).toBeNull();
	});

	it("finds what the open book's search finds: accents, case and word order ignored (LESE-413.9)", async () => {
		const text = `${"filler words here ".repeat(150)}Ein Café am Fluss. The dog was running home.`;
		await library({ a1: text });
		for (const query of ["cafe", "CAFÉ", "running dog", "dog run"]) {
			const group = await searchText(query);
			const inBook = findInText(text, query);
			expect(inBook).toHaveLength(1);
			expect(group?.items.map((r) => r.char)).toEqual([inBook[0]?.matches[0]?.[0]]);
			expect(marked(group?.items[0] as never)).toEqual(
				inBook[0]?.matches.map(([s, e]) => text.slice(s, e)),
			);
		}
		expect(await searchText("dogs")).toBeNull();
		expect(findInText(text, "dogs")).toEqual([]);
	});

	it("is empty without an index", async () => {
		await library({ a1: "anything" });
		await dropIndex();
		expect(await searchText("anything")).toBeNull();
	});
});
