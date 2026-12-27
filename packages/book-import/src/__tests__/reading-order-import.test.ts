// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DOMParser as LinkedomDOMParser } from "linkedom";
import { describe, expect, it } from "vitest";
import { parseReadingList } from "../reading-list/cbl";
import { READING_ORDER_LINE_MAX, trimTrailingSeparators } from "../reading-list/comic-issues";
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
			"Thanos Rising #1 (2013)",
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
			year: null,
		});
		expect(parsed.unparsed).toEqual([
			{ lineNo: 1, text: "Read these in order:" },
			{ lineNo: 5, text: "Avengers #31-25" },
		]);
	});

	it("names an unnamed list after its title line or first series and refuses one past the entry limit", () => {
		expect(parseReadingOrderText("My Hickman order\n\nAvengers #1").name).toBe("My Hickman order");
		expect(parseReadingOrderText("Avengers Vol. 5 #1\nInfinity (Event)").name).toBe(
			"Avengers Vol. 5 reading order",
		);
		expect(parseReadingOrderText("Avengers #1\nnotes").name).toBe("Avengers reading order");
		expect(parseReadingOrderText("Infinity (Event)").name).toBe("Infinity reading order");
		expect(parseReadingOrderText("just words").name).toBe("just words");
		expect(parseReadingOrderText("").name).toBe("Reading order");
		expect(() => parseReadingOrderText("Avengers #1-500\n".repeat(5))).toThrow(
			"READING_LIST_TOO_LARGE",
		);
		expect(() => parseReadingOrderText(`${"x".repeat(5 * 1024 * 1024)}\nAvengers #1`)).toThrow(
			"READING_LIST_TOO_LARGE",
		);
	});
});

describe("reading order lines past the line limit", () => {
	// Before the cap a 320k-character line of separators took over a minute.
	it("skips an over-long line quickly instead of parsing it", () => {
		const long = `Avengers ${":-, ".repeat(75_000)}#1`;
		const started = performance.now();
		const parsed = parseReadingOrderText(`${long}\nAvengers #2`);
		expect(performance.now() - started).toBeLessThan(1000);
		expect(parsed.entries.map((entry) => entry.title)).toEqual(["Avengers #2"]);
		expect(parsed.unparsed).toEqual([{ lineNo: 1, text: long.slice(0, READING_ORDER_LINE_MAX) }]);
	});

	it("reads a line just under the limit", () => {
		const series = `Avengers${" x".repeat((READING_ORDER_LINE_MAX - 20) / 2)}`;
		expect(parseReadingOrderText(`${series} #1`).entries).toHaveLength(1);
	});

	it("trims trailing separators of any length in linear time", () => {
		const started = performance.now();
		expect(trimTrailingSeparators(`Avengers${" ,:-".repeat(100_000)}`)).toBe("Avengers");
		expect(trimTrailingSeparators(`a${" -".repeat(100_000)}b`)).toBe(`a${" -".repeat(100_000)}b`);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it("cuts page rows to the line limit", () => {
		const title = "Avengers ".repeat(100);
		const event = "Infinity ".repeat(100);
		const { lines } = readingOrderPageLines(
			`<ol class="issues"><li class="issue"><span class="issue-title">${title}#1</span></li><li class="evrow"><div class="ev-line"><a>${event}</a></div></li></ol>`,
			linkedom(),
		);
		expect(lines.map((line) => line.length)).toEqual([
			READING_ORDER_LINE_MAX,
			READING_ORDER_LINE_MAX,
		]);
		expect(lines[1].endsWith(" (Event)")).toBe(true);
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
			"Starfall: Prelude #1 (2009)",
			"Night Wardens #1 (2009)",
			"Night Wardens #2 (2009)",
			"Wardens vs. Watchers (Event)",
			"Starfall Vol. 2 #1 (2013)",
			"Starfall Vol. 2 #4.NOW (2013)",
			"Comet Riders Vol. 3 #0.1 (2013)",
			"Eclipse (Event)",
			"Starfall Vol. 2 #5 (2014)",
			"Last Light (2015) (Event)",
		]);
		expect(parsed.unparsed).toEqual([]);
		expect(page.lines.some((line) => line.startsWith("If you only want"))).toBe(false);
	});

	it("keeps volumes and special numbers", () => {
		expect(parsed.entries[0]).toEqual({
			title: "Starfall: Prelude #1 (2009)",
			series: "Starfall: Prelude",
			number: 1,
			volume: null,
			year: 2009,
		});
		expect(parsed.entries[5]).toEqual({
			title: "Starfall Vol. 2 #4.NOW (2013)",
			series: "Starfall",
			number: null,
			volume: "2",
			year: 2013,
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
