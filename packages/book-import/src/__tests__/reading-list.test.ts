import { COLLECTION_ENTRIES_PUSH_MAX } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	parseReadingList,
	READING_LIST_MAX_BYTES,
	READING_LIST_MAX_ENTRIES,
} from "../reading-list/cbl";

const parser = new DOMParser();
const encode = (xml: string) => new TextEncoder().encode(xml);

const cbl = (books: string, name = "<Name>Marvel part 7</Name>") =>
	encode(
		`<?xml version="1.0"?><ReadingList xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${name}<NumIssues>3</NumIssues><Books>${books}</Books><Matchers/></ReadingList>`,
	);

const codeOf = (work: () => unknown) => {
	try {
		work();
		return "parsed";
	} catch (err) {
		return (err as Error).message;
	}
};

describe("parseReadingList", () => {
	it("reads the list's name and its issues in order", () => {
		const list = parseReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="141" Volume="1963" Year="1981"><Database Name="cv" Series="3092" Issue="21170"/></Book>' +
					'<Book Series="  The   Avengers " Number="1.5"/>' +
					'<Book Series="X-Factor" Number="1.MU"/>' +
					'<Book Series="Annuals"/>',
			),
			"ignored.cbl",
			parser,
		);
		expect(list).toEqual({
			name: "Marvel part 7",
			entries: [
				{
					title: "Uncanny X-Men (1963) #141",
					series: "Uncanny X-Men",
					number: 141,
					volume: "1963",
					year: null,
				},
				{
					title: "The Avengers #1.5",
					series: "The Avengers",
					number: 1.5,
					volume: null,
					year: null,
				},
				{ title: "X-Factor #1.MU", series: "X-Factor", number: null, volume: null, year: null },
				{ title: "Annuals", series: "Annuals", number: null, volume: null, year: null },
			],
		});
	});

	it("names the list after its file when it has no name, and skips a book without a series", () => {
		const list = parseReadingList(
			cbl('<Book Number="3"/><Book Series="Saga" Number="2"/>', ""),
			"Saga order.CBL",
			parser,
		);
		expect(list.name).toBe("Saga order");
		expect(list.entries.map((e) => e.title)).toEqual(["Saga #2"]);
	});

	it("keeps a number past the sync limit as text only", () => {
		const [entry] = parseReadingList(
			cbl('<Book Series="Big" Number="999999"/>'),
			"a.cbl",
			parser,
		).entries;
		expect(entry).toEqual({
			title: "Big #999999",
			series: "Big",
			number: null,
			volume: null,
			year: null,
		});
	});

	it("refuses a document with a DOCTYPE or entities unparsed", () => {
		const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><ReadingList><Name>&lol2;</Name><Books><Book Series="&lol2;" Number="1"/></Books></ReadingList>`;
		expect(codeOf(() => parseReadingList(encode(laughs), "a.cbl", parser))).toBe(
			"READING_LIST_BROKEN",
		);
		const external = `<?xml version="1.0"?><!DOCTYPE r SYSTEM "file:///etc/passwd"><ReadingList><Books><Book Series="A" Number="1"/></Books></ReadingList>`;
		expect(codeOf(() => parseReadingList(encode(external), "a.cbl", parser))).toBe(
			"READING_LIST_BROKEN",
		);
	});

	it("refuses malformed XML, a foreign root and deep nesting", () => {
		for (const xml of [
			"<ReadingList><Books><Book Series='A'>",
			"not xml at all",
			"<ComicInfo><Series>A</Series></ComicInfo>",
			`<ReadingList><Books>${"<x>".repeat(5000)}${"</x>".repeat(5000)}<Book Series="A"/></Books></ReadingList>`,
		]) {
			expect(codeOf(() => parseReadingList(encode(xml), "a.cbl", parser))).toBe(
				"READING_LIST_BROKEN",
			);
		}
	});

	it("refuses an unclosed tag, comment or PI however long the file", () => {
		for (const xml of ["<".repeat(200_000), "<!--".repeat(50_000), "<?".repeat(100_000)]) {
			expect(codeOf(() => parseReadingList(encode(xml), "a.cbl", parser))).toBe(
				"READING_LIST_BROKEN",
			);
		}
	});

	it("reads a list whose attribute values hold a '>'", () => {
		const list = parseReadingList(
			cbl('<Book Series="Batman -> Detective" Number="1"/>'.repeat(40)),
			"a.cbl",
			parser,
		);
		expect(list.entries).toHaveLength(40);
		expect(list.entries[0].series).toBe("Batman -> Detective");
	});

	it("stays under the sync push cap", () => {
		expect(READING_LIST_MAX_ENTRIES).toBeLessThan(COLLECTION_ENTRIES_PUSH_MAX);
	});

	// happy-dom parses no CDATA, so only a comment is tried here.
	it("does not count a tag inside a comment as nesting", () => {
		const deepComment = `<!--${"<x>".repeat(100)}-->`;
		const list = parseReadingList(
			cbl(`${deepComment}<Book Series="A" Number="1"/>`),
			"a.cbl",
			parser,
		);
		expect(list.entries).toHaveLength(1);
	});

	it("refuses a file or a list past the limits", () => {
		const big = new Uint8Array(READING_LIST_MAX_BYTES + 1);
		expect(codeOf(() => parseReadingList(big, "a.cbl", parser))).toBe("READING_LIST_TOO_LARGE");
		const many = '<Book Series="A" Number="1"/>'.repeat(READING_LIST_MAX_ENTRIES + 1);
		expect(codeOf(() => parseReadingList(cbl(many), "a.cbl", parser))).toBe(
			"READING_LIST_TOO_LARGE",
		);
		const atLimit = '<Book Series="A" Number="1"/>'.repeat(READING_LIST_MAX_ENTRIES);
		expect(parseReadingList(cbl(atLimit), "a.cbl", parser).entries).toHaveLength(
			READING_LIST_MAX_ENTRIES,
		);
	});

	it("refuses a list without one issue", () => {
		expect(codeOf(() => parseReadingList(cbl(""), "a.cbl", parser))).toBe("READING_LIST_EMPTY");
	});
});
