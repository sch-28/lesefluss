// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { describe, expect, it } from "vitest";
import { parseReadingList } from "../reading-list/cbl";
import { readingOrderPageLines } from "../reading-list/reading-order-page";
import { parseReadingOrderText } from "../reading-list/reading-order-text";
import type { DomParserLike } from "../types";

const linkedom = () => new LinkedomDOMParser() as unknown as DomParserLike;
const pageHtml = readFileSync(
	new URL("../test-fixtures/reading-order-page.html", import.meta.url),
	"utf8",
);
/** The real Hickman guide page, kept out of the repo; this check runs only where it exists. */
const privateHickman = join(
	homedir(),
	".cache/lesefluss-review-3.2.0/reading-order-fixture/reading-order-hickman.html",
);

const linkFields = (entries: { series: string; number: number | null; volume: string | null }[]) =>
	entries.map(({ series, number, volume }) => ({ series, number, volume }));

describe("parseReadingOrderText", () => {
	it("makes the entries an equivalent .cbl makes, by the fields that link a book", () => {
		const pasted = parseReadingOrderText(
			[
				"Avengers Vol. 5 #35",
				"New Avengers Vol. 3 #1-2",
				"Thanos Rising #1 (2013)",
				"Avengers Vol. 5 #24.NOW",
			].join("\n"),
		);
		const cbl = parseReadingList(
			new TextEncoder().encode(
				`<?xml version="1.0"?><ReadingList><Name>x</Name><Books>
				<Book Series="Avengers" Volume="5" Number="35"/>
				<Book Series="New Avengers" Volume="3" Number="1"/>
				<Book Series="New Avengers" Volume="3" Number="2"/>
				<Book Series="Thanos Rising" Number="1"/>
				<Book Series="Avengers" Volume="5" Number="24.NOW"/>
				</Books></ReadingList>`,
			),
			"x.cbl",
			linkedom(),
		);
		expect(linkFields(pasted.entries)).toEqual(linkFields(cbl.entries));
		expect(pasted.entries.map((entry) => entry.title)).toEqual([
			"Avengers Vol. 5 #35",
			"New Avengers Vol. 3 #1",
			"New Avengers Vol. 3 #2",
			"Thanos Rising #1",
			"Avengers Vol. 5 #24.NOW",
		]);
		expect(pasted.unparsed).toEqual([]);
	});

	it("lists the lines it could not read with their line numbers and drops blank ones", () => {
		const parsed = parseReadingOrderText(
			"Read these in order:\n\n1. Avengers #1\n- Avengers #2\nAvengers #31-25\nInfinity (Event)\n",
			"  My   list ",
		);
		expect(parsed.name).toBe("My list");
		expect(parsed.entries.map((entry) => entry.title)).toEqual([
			"Avengers #1",
			"Avengers #2",
			"Infinity (Event)",
		]);
		expect(parsed.entries[2]).toEqual({
			title: "Infinity (Event)",
			series: "Infinity",
			number: null,
			volume: null,
		});
		expect(parsed.unparsed).toEqual([
			{ lineNo: 1, text: "Read these in order:" },
			{ lineNo: 5, text: "Avengers #31-25" },
		]);
	});

	it("names an unnamed list and refuses one past the entry limit", () => {
		expect(parseReadingOrderText("Avengers #1").name).toBe("Reading list");
		expect(() => parseReadingOrderText("Avengers #1-500\n".repeat(5))).toThrow(
			"READING_LIST_TOO_LARGE",
		);
		expect(() => parseReadingOrderText(`${"x".repeat(5 * 1024 * 1024)}\nAvengers #1`)).toThrow(
			"READING_LIST_TOO_LARGE",
		);
	});
});

describe("readingOrderPageLines: a comicbookreadingorders.com list page", () => {
	const page = readingOrderPageLines(pageHtml, linkedom());
	const parsed = parseReadingOrderText(page.lines.join("\n"), page.name);

	it("names the list after the page", () => {
		expect(parsed.name).toBe("The Starfall Saga (2009-2015)");
	});

	it("gives the issue and event rows in page order and skips the note", () => {
		expect(parsed.entries.map((entry) => entry.title)).toEqual([
			"Starfall: Prelude #1",
			"Night Wardens #1",
			"Night Wardens #2",
			"Wardens vs. Watchers (Event)",
			"Starfall Vol. 2 #1",
			"Starfall Vol. 2 #4.NOW",
			"Comet Riders Vol. 3 #0.1",
			"Eclipse (Event)",
			"Starfall Vol. 2 #5",
			"Last Light (2015) (Event)",
		]);
		expect(parsed.unparsed).toEqual([]);
		expect(page.lines.some((line) => line.startsWith("If you only want"))).toBe(false);
	});

	it("keeps volumes and special numbers", () => {
		expect(parsed.entries[0]).toEqual({
			title: "Starfall: Prelude #1",
			series: "Starfall: Prelude",
			number: 1,
			volume: null,
		});
		expect(parsed.entries[5]).toEqual({
			title: "Starfall Vol. 2 #4.NOW",
			series: "Starfall",
			number: null,
			volume: "2",
		});
		expect(parsed.entries[6]?.number).toBe(0.1);
	});

	it("finds nothing on a page without a list", () => {
		expect(
			readingOrderPageLines("<html><body><p>Hi #1</p></body></html>", linkedom()).lines,
		).toEqual([]);
	});

	it.skipIf(!existsSync(privateHickman))(
		"reads the real Hickman guide as 232 issues and 3 events (local only)",
		() => {
			const real = readingOrderPageLines(readFileSync(privateHickman, "utf8"), linkedom());
			const list = parseReadingOrderText(real.lines.join("\n"), real.name);
			const events = list.entries.filter((entry) => entry.title.endsWith("(Event)"));
			expect(list.entries.length - events.length).toBe(232);
			expect(events).toHaveLength(3);
			expect(list.unparsed).toEqual([]);
		},
	);
});
