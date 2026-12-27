import { describe, expect, it } from "vitest";
import { parseIssueLine, parseIssueNumbers } from "../reading-list/comic-issues";

describe("issue numbers and lines", () => {
	it.each([
		["5-9", ["5", "6", "7", "8", "9"]],
		["0.1,1-2", ["0.1", "1", "2"]],
		["24.NOW", ["24.NOW"]],
		["14AU", ["14.AU"]],
		["10-AI", ["10.AI"]],
		["3.1-3.3", ["3.1", "3.2", "3.3"]],
		["1-2,1.1-2.1", ["1", "2", "1.1", "2.1"]],
		["11-12.1", ["11", "12", "12.1"]],
		["007", ["7"]],
		["½", ["0.5"]],
		["1 – 3", ["1", "2", "3"]],
	])("expands #%s", (spec, expected) => {
		expect(parseIssueNumbers(spec)).toEqual(expected);
	});

	it.each(["31-25", "581=588", "1-99999", "", "one"])("refuses #%s", (spec) => {
		expect(parseIssueNumbers(spec)).toBeNull();
	});

	it("reads issue lines and refuses prose", () => {
		expect(parseIssueLine("Fear Itself #7.1: Captain America")).toEqual({
			series: "Fear Itself",
			volume: null,
			numbers: ["7.1"],
			year: null,
		});
		expect(parseIssueLine("Captain America Vol. 9 Annual #1 (2018)")).toEqual({
			series: "Captain America Annual",
			volume: "9",
			numbers: ["1"],
			year: 2018,
		});
		expect(parseIssueLine("Avengers #1 - 3")?.numbers).toEqual(["1", "2", "3"]);
		expect(parseIssueLine("Age of Ultron #10 - First appearance of Angela")?.numbers).toEqual([
			"10",
		]);
		expect(parseIssueLine("The cover to #112 still said The Incredible Hulk.")).toBeNull();
		expect(parseIssueLine("Read Secret Wars #0-4, Thors #1-3, Secret Wars #5")).toBeNull();
	});
});
