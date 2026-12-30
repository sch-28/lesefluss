// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findEventList, parseBundleName } from "../reading-list/bundle-name";
import { comicSeriesKey } from "../reading-list/comic-issues";

const listing = readFileSync(
	new URL("../test-fixtures/comic-bundle-names.txt", import.meta.url),
	"utf8",
)
	.split("\n")
	.filter(Boolean);

/** "series|volume|number|year" per issue, compact enough for a table. */
const issuesOf = (fileName: string) =>
	parseBundleName(fileName).issues.map(
		(issue) => `${issue.seriesKey}|${issue.volume ?? ""}|${issue.number}|${issue.year ?? ""}`,
	);
const run = (series: string, volume: string, numbers: (number | string)[], year: number | "") =>
	numbers.map((number) => `${series}|${volume}|${number}|${year}`);
const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("parseBundleName: the parent ticket's examples", () => {
	it.each([
		[
			"070. Fantastic Four #570-578 (1961) (Digital) (TPB).cbz",
			run("fantastic four", "", range(570, 578), 1961),
		],
		[
			"016. Avengers Vol. 5 #5-9, New Avengers Vol. 3 #4-6, (2013) (Digital) (TPB).cbz",
			[...run("avengers", "5", range(5, 9), 2013), ...run("new avengers", "3", range(4, 6), 2013)],
		],
		[
			"052. Fantastic Four #600-611 (1961), FF #12-23 (2011), (Digital) (TPB).cbz",
			[...run("fantastic four", "", range(600, 611), 1961), ...run("ff", "", range(12, 23), 2011)],
		],
		[
			"127. Avengers Vol. 5 #24.NOW + Annual #1 (2013), Hulk Vol. 3 #1 (2014).cbz",
			[
				...run("avengers", "5", ["24.NOW"], 2013),
				...run("avengers annual", "5", [1], 2013),
				...run("hulk", "3", [1], 2014),
			],
		],
		[
			"054. New Avengers Vol. 3 #16.NOW-17 (2013).cbz",
			run("new avengers", "3", ["16.NOW", 17], 2013),
		],
		["127. Avengers Vol. 5 #34.1-34.2 (2013).cbz", run("avengers", "5", ["34.1", "34.2"], 2013)],
		[
			"032. Guardians of The Galaxy Vol. 3 #0.1,1-4 (2013) (Digital) (TPB).cbz",
			run("guardians of the galaxy", "3", ["0.1", 1, 2, 3, 4], 2013),
		],
		[
			"057. New Avengers Vol. 3 #18-23 + Annual #1, Thor - God of Thunder, (2013).cbz",
			[
				...run("new avengers", "3", range(18, 23), 2013),
				...run("new avengers annual", "3", [1], 2013),
			],
		],
	])("%s", (fileName, expected) => {
		expect(issuesOf(fileName)).toEqual(expected);
		expect(parseBundleName(fileName).unparsed).toEqual([]);
	});

	it("keeps the order prefix and a readable title", () => {
		const bundle = parseBundleName("set-a/030. Thanos Rising (2013) (Digital) (TPB).cbz");
		expect(bundle.order).toBe(30);
		expect(bundle.title).toBe("Thanos Rising (2013) (Digital) (TPB)");
	});

	it("keeps a series named without issues as a whole series with its start year", () => {
		expect(parseBundleName("030. Thanos Rising (2013) (Digital) (TPB).cbz").wholeSeries).toEqual([
			{ seriesKey: "thanos rising", series: "Thanos Rising", volume: null, year: 2013 },
		]);
		expect(
			parseBundleName(
				"057. New Avengers Vol. 3 #18-23 + Annual #1, Thor - God of Thunder, (2013).cbz",
			).wholeSeries,
		).toEqual([
			{
				seriesKey: "thor god of thunder",
				series: "Thor - God of Thunder",
				volume: null,
				year: 2013,
			},
		]);
		expect(parseBundleName("032. SHIELD Vol. 2 (2011).cbz").wholeSeries).toEqual([
			{ seriesKey: "shield", series: "SHIELD", volume: "2", year: 2011 },
		]);
	});

	it("reads S.H.I.E.L.D. and SHIELD as one series", () => {
		const dotted = parseBundleName("129. S.H.I.E.L.D. (2010) (Digital) (TPB).cbz").wholeSeries[0];
		expect(dotted.seriesKey).toBe("shield");
		expect(comicSeriesKey("Agents of S.H.I.E.L.D.")).toBe(comicSeriesKey("Agents of SHIELD"));
		expect(comicSeriesKey("U.S.Avengers")).toBe("us avengers");
	});

	it.each([
		["097. Infinity (Event) (Digital).cbz", "infinity", "Infinity", null],
		[
			"027. Dark Reign - Part 1 (Event) (Digital) (F)-001.cbz",
			"dark reign part 1",
			"Dark Reign - Part 1",
			null,
		],
		["177. Secret Wars (2015) (Event) (Digital) (TPB).cbz", "secret wars", "Secret Wars", 2015],
	])("reads %s as one whole event", (fileName, eventKey, title, year) => {
		const bundle = parseBundleName(fileName);
		expect(bundle.kind).toBe("event");
		expect(bundle.event).toEqual({ eventKey, title, year });
		expect(bundle.issues).toEqual([]);
	});

	it.each([
		["(TPB0", "002. Avengers Vol. 4 #1-2 (2010) (Digital) (TPB0.cbz"],
		["(Digtal)", "002. Avengers Vol. 4 #1-2 (2010) (Digtal) (TPB).cbz"],
		["(F)-001", "002. Avengers Vol. 4 #1-2 (2010) (Digital) (F)-001.cbz"],
	])("drops the noise %s", (_noise, fileName) => {
		expect(issuesOf(fileName)).toEqual(run("avengers", "4", [1, 2], 2010));
		expect(parseBundleName(fileName).unparsed).toEqual([]);
	});

	it("keeps the end of an issue range that has no year after it", () => {
		expect(issuesOf("070. Fantastic Four #570-578.cbz")).toEqual(
			run("fantastic four", "", range(570, 578), ""),
		);
		expect(issuesOf("071. Fantastic Four #579-588 (2010) (Digital) (F)-001.cbz")).toEqual(
			run("fantastic four", "", range(579, 588), 2010),
		);
	});

	it("reads an absurdly long name quickly", () => {
		const started = performance.now();
		parseBundleName(`001. Avengers${" ,:-".repeat(100_000)}#1 (2012).cbz`);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it("tells volumes apart and leaves the volume out when the name gives none", () => {
		expect(issuesOf("1. Avengers Vol. 10 #1 (2023).cbz")).toEqual(run("avengers", "10", [1], 2023));
		expect(issuesOf("1. Avengers #1 (2023).cbz")).toEqual(run("avengers", "", [1], 2023));
	});
});

describe("parseBundleName: names that are hard to split", () => {
	it.each([
		[
			"185. Doctor Strange Vol. 5 #18-20   Annual #1 (2018) (Digital) (TPB).cbz",
			[
				...run("doctor strange", "5", range(18, 20), 2018),
				...run("doctor strange annual", "5", [1], 2018),
			],
		],
		[
			"052. Patsy Walker, A.K.A. Hellcat #1-5 (2016) (Digital) (TPB).cbz",
			run("patsy walker aka hellcat", "", range(1, 5), 2016),
		],
		[
			"014. Amazing Spider-Man #698-700 (1963), Avenging Spider-Man #15.1,16 (2012), Daredevil Vol. 3 #22 (2011), (Digital) (TPB).cbz",
			[
				...run("amazing spider man", "", range(698, 700), 1963),
				...run("avenging spider man", "", ["15.1", 16], 2012),
				...run("daredevil", "3", [22], 2011),
			],
		],
		["041. Daredevil Vol. 6 Annual #1 (2019).cbz", run("daredevil annual", "6", [1], 2019)],
	])("%s", (fileName, expected) => {
		expect(issuesOf(fileName)).toEqual(expected);
	});

	it("says which part of a name it could not read", () => {
		const bundle = parseBundleName("053. Venom Vol. 2 #31-25 (2011) (Digital) (TPB).cbz");
		expect(bundle.issues).toEqual([]);
		expect(bundle.unparsed).toEqual(["Venom Vol. 2 #31-25"]);
	});

	it("reads an (Arc) bundle like an event and keeps its year", () => {
		const bundle = parseBundleName("067. The Best Defense (Arc) (2019) (Digital) (TPB).cbz");
		expect(bundle.kind).toBe("event");
		expect(bundle.event).toEqual({
			eventKey: "the best defense",
			title: "The Best Defense",
			year: 2019,
		});
	});
});

describe("event bundles and their lists", () => {
	const infinityList = [
		"Avengers Vol. 5 #14",
		"",
		"Infinity #1 (2013)",
		"Infinity: Against the Tide #1 (2013)",
		"Read the tie-ins of #3 after this one.",
		"Nova Vol. 5 #8",
	].join("\n");

	it("yields the list's issues in order when a list is given", () => {
		const bundle = parseBundleName("097. Infinity (Event) (Digital).cbz", infinityList);
		expect(
			bundle.issues.map((issue) => `${issue.seriesKey}|${issue.volume ?? ""}|${issue.number}`),
		).toEqual(["avengers|5|14", "infinity||1", "infinity against the tide||1", "nova|5|8"]);
		expect(bundle.event?.eventKey).toBe("infinity");
	});

	it("yields only the whole event without a list", () => {
		const bundle = parseBundleName("097. Infinity (Event) (Digital).cbz");
		expect(bundle.issues).toEqual([]);
		expect(bundle.event?.eventKey).toBe("infinity");
	});

	it("finds the list beside its bundle by title and year, not by number", () => {
		const lists = [
			"set-a/004. Infinity.txt",
			"set-b/004. Infinity.txt",
			"set-a/006. Inhumanity.txt",
			"set-b/011. Secret Wars (2015).txt",
			"set-b/012. Secret Wars (1984).txt",
		];
		expect(findEventList("set-a/097. Infinity (Event) (Digital).cbz", lists)).toBe(
			"set-a/004. Infinity.txt",
		);
		expect(findEventList("set-b/177. Secret Wars (2015) (Event) (Digital).cbz", lists)).toBe(
			"set-b/011. Secret Wars (2015).txt",
		);
		expect(findEventList("set-c/006. Infinity (Event) (Digital).cbz", lists)).toBeNull();
		expect(findEventList("set-a/141. Revolutionary War (Event) (Digital).cbz", lists)).toBeNull();
	});
});

const readsWhole = (path: string) => {
	const bundle = parseBundleName(path);
	if (bundle.unparsed.length) return false;
	return bundle.kind === "event"
		? bundle.event !== null
		: bundle.issues.length + bundle.wholeSeries.length > 0;
};

describe("a made-up archive listing covering every name pattern", () => {
	const bundles = listing.filter((path) => path.endsWith(".cbz"));
	const lists = listing.filter((path) => path.endsWith(".txt"));

	it("reads at least 95% of its bundle names and names the one it cannot", () => {
		const unread = bundles.filter((path) => !readsWhole(path));
		expect(bundles.length).toBeGreaterThanOrEqual(40);
		expect(unread).toEqual(["set-a/028. Granite Vol. 3 #31-25 (2015) (Digital) (TPB).cbz"]);
	});

	it("pairs every event bundle of a folder that ships its lists", () => {
		const events = bundles.filter(
			(path) => path.startsWith("set-a/") && parseBundleName(path).kind === "event",
		);
		expect(events.length).toBeGreaterThanOrEqual(5);
		for (const path of events) expect(findEventList(path, lists), path).not.toBeNull();
	});
});

/** A real archive listing, kept out of the repo; this check runs only where it exists. */
const privateListing = join(
	homedir(),
	".cache/lesefluss-review-3.2.0/reading-order-fixture/bucket-files.txt",
);

describe.skipIf(!existsSync(privateListing))("a real archive listing (local only)", () => {
	it("reads at least 95% of its bundle names", () => {
		const bundles = readFileSync(privateListing, "utf8")
			.split("\n")
			.filter((path) => path.endsWith(".cbz"));
		const read = bundles.filter(readsWhole);
		expect(read.length / bundles.length).toBeGreaterThanOrEqual(0.95);
	});
});
