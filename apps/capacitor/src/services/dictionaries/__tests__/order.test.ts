import { describe, expect, it } from "vitest";
import type { DictionaryRow } from "../../db/schema";
import {
	lookupSummary,
	moveSource,
	orderedSources,
	serializeOrder,
	sourcesForBook,
} from "../order";

const row = (id: string, over: Partial<DictionaryRow> = {}) =>
	({ id, name: id, sourceLang: null, enabled: true, status: "ready", ...over }) as DictionaryRow;

const ids = (sources: readonly { id: string }[]) => sources.map((s) => s.id);
const order = (dictionaries: DictionaryRow[], stored: string, wiktionaryEnabled = true) =>
	orderedSources(dictionaries, { order: stored, wiktionaryEnabled });

describe("orderedSources", () => {
	it("puts Wiktionary last when nothing is stored", () => {
		expect(ids(order([row("a"), row("b")], ""))).toEqual(["a", "b", "wiktionary"]);
	});

	it("follows the stored order, dropping removed ids and rows not ready", () => {
		const rows = [row("a"), row("b"), row("c", { status: "importing" })];
		expect(ids(order(rows, "b wiktionary gone a c"))).toEqual(["b", "wiktionary", "a"]);
	});

	it("puts a newly added dictionary right above Wiktionary", () => {
		expect(ids(order([row("a"), row("b"), row("new")], "a wiktionary b"))).toEqual([
			"a",
			"new",
			"wiktionary",
			"b",
		]);
	});

	it("keeps a turned-off source in the order, marked off", () => {
		const sources = order([row("a", { enabled: false })], "wiktionary a", false);
		expect(sources.map((s) => [s.id, s.enabled])).toEqual([
			["wiktionary", false],
			["a", false],
		]);
	});
});

describe("moveSource", () => {
	const sources = order([row("a"), row("b")], "");

	it("moves one source and keeps the others in order", () => {
		expect(serializeOrder(moveSource(sources, "wiktionary", 0))).toBe("wiktionary a b");
		expect(serializeOrder(moveSource(sources, "a", 1))).toBe("b a wiktionary");
	});

	it("clamps past either end, and leaves an unknown id alone", () => {
		expect(serializeOrder(moveSource(sources, "a", 9))).toBe("b wiktionary a");
		expect(serializeOrder(moveSource(sources, "b", -1))).toBe("b a wiktionary");
		expect(serializeOrder(moveSource(sources, "x", 0))).toBe("a b wiktionary");
	});
});

describe("sourcesForBook", () => {
	const rows = [row("de", { sourceLang: "de" }), row("any"), row("en", { sourceLang: "en" })];

	it("puts the book's language, Any and Wiktionary first, each group in the user's order", () => {
		const sources = order(rows, "de wiktionary any en");
		expect(ids(sourcesForBook(sources, "en-GB"))).toEqual(["wiktionary", "any", "en", "de"]);
		expect(ids(sourcesForBook(sources, "de"))).toEqual(["de", "wiktionary", "any", "en"]);
	});

	it("keeps the user's order for a book without a language", () => {
		expect(ids(sourcesForBook(order(rows, "en de"), null))).toEqual([
			"en",
			"de",
			"any",
			"wiktionary",
		]);
	});

	it("leaves out what is turned off", () => {
		const sources = order([row("a", { enabled: false }), row("b")], "", false);
		expect(ids(sourcesForBook(sources, "en"))).toEqual(["b"]);
	});
});

describe("lookupSummary (LESE-416.3)", () => {
	it("names what a lookup asks, and says when all is off", () => {
		expect(lookupSummary(order([row("a"), row("b", { enabled: false })], ""), true)).toBe(
			"1 offline · Wiktionary · Wikipedia",
		);
		expect(lookupSummary(order([], "", true), false)).toBe("Wiktionary");
		expect(lookupSummary(order([], "", false), false)).toBe("All off");
		expect(lookupSummary(undefined, true)).toBe("Look up words while reading");
	});
});
