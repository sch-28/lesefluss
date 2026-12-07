// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CASES, type CaseCoverage } from "./case-matrix.cases";

const app = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, app), "utf8");

type Row = { id: string; marks: string };

/** Every row of the §17 tables: its id and its Test column, like `U, E`. */
function matrixRows(doc: string): Row[] {
	const section = doc.slice(doc.indexOf("## 17."), doc.indexOf("\n## 18."));
	// The property table (P, W) has no Test column.
	return [...section.matchAll(/^\| ([A-Z]\d+[a-z0-9]*) \|(.*)\|\s*$/gm)].map((m) => {
		const cells = m[2].split("|");
		return { id: m[1], marks: cells.length >= 5 ? cells[2].trim() : "" };
	});
}

const TICKET = /^LESE-\d+(\.\d+)?$/;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const withoutComments = (source: string) =>
	source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** A running test or block whose title starts with `title`; never `.skip(`, `.fixme(` or `.todo(`. */
const hasTest = (source: string, title: string) =>
	new RegExp(`(?<![.\\w])(?:it|test|describe)\\(\\s*["'\`]${escapeRegExp(title)}`).test(
		withoutComments(source),
	);

/** A row of a running `it.each` table, by its first cell. */
const hasEachRow = (source: string, row: string) => {
	const code = withoutComments(source);
	return (
		/(?<![.\w])it\.each\(/.test(code) &&
		new RegExp(`\\[\\s*["'\`]${escapeRegExp(row)}["'\`],`).test(code)
	);
};

const isUnit = (c: CaseCoverage) => c === "here" || "test" in c;
// Touch input (ET), forced injectors (Ex), the app lane (EA) and 1 fps frames (E-1fps) exist only in their lane: no rule stands in.
const LANE_ONLY = /\bE(?:[TxA]\b|-1fps)/;
const isHarness = (c: CaseCoverage, marks: string) =>
	c !== "here" && ("spec" in c || ("rule" in c && Boolean(c.rule) && !LANE_ONLY.test(marks)));
const isAppSpec = (c: CaseCoverage) => c !== "here" && "spec" in c && c.spec.startsWith("e2e-app/");
const isElsewhere = (c: CaseCoverage) =>
	c !== "here" && ("lane" in c || "open" in c || "none" in c);

function entryProblem(id: string, c: CaseCoverage, source: (path: string) => string | null) {
	if (c === "here") {
		const here = source("src/reader/position/__tests__/case-matrix.test.ts") ?? "";
		return hasTest(here, `${id}: `)
			? null
			: `${id} has no test titled "${id}: …" in case-matrix.test.ts`;
	}
	if ("test" in c || "spec" in c) {
		const file = "test" in c ? c.test : c.spec;
		if ("test" in c ? !file.startsWith("src/") : !/^e2e(-app)?\//.test(file))
			return `${id} names ${file} as the wrong kind of test`;
		if ("rule" in c && !c.rule) return `${id} lets a unit test stand in for a harness without why`;
		const text = source(file);
		if (text === null) return `${id} names ${file}, which does not exist`;
		if ("row" in c && c.row)
			return hasEachRow(text, c.title)
				? null
				: `${id} names "${c.title}", not a row of a running it.each in ${file}`;
		return hasTest(text, c.title)
			? null
			: `${id} names "${c.title}", not a running test in ${file}`;
	}
	if ("lane" in c) {
		if (c.lane !== "device") return `${id} names the ${c.lane} lane, not a test in it`;
		return TICKET.test(c.ticket) ? null : `${id} names no device ticket`;
	}
	if ("open" in c)
		return TICKET.test(c.ticket) && c.open ? null : `${id} is open without a ticket and why`;
	return c.none ? null : `${id} says no test is needed without saying why`;
}

/** Why the entries do not cover `row`, or null when they do. */
function coverageProblem(
	row: Row,
	coverage: CaseCoverage | CaseCoverage[] | undefined,
	source: (path: string) => string | null,
): string | null {
	const { id, marks } = row;
	if (!coverage) return `${id} has no test and no lane in case-matrix.cases.ts`;
	const entries = Array.isArray(coverage) ? coverage : [coverage];
	for (const entry of entries) {
		const problem = entryProblem(id, entry, source);
		if (problem) return problem;
	}
	if (/\bU\b/.test(marks) && !entries.some((c) => isUnit(c) || isElsewhere(c)))
		return `${id} is marked U and names no unit test`;
	if (/\bE/.test(marks) && !entries.some((c) => isHarness(c, marks) || isElsewhere(c)))
		return `${id} is marked ${marks} and names no harness test or lane`;
	if (/\bEA\b/.test(marks) && !entries.some((c) => isAppSpec(c) || isElsewhere(c)))
		return `${id} is marked ${marks} and names no e2e-app spec`;
	return null;
}

const source = (path: string) => (existsSync(new URL(path, app)) ? read(path) : null);

describe("the §17 case matrix", () => {
	const rows = matrixRows(read("../../docs/reader-position-design/part-3.md"));
	const ids = rows.map((r) => r.id);

	it("is read from the design doc, with each row's Test column", () => {
		expect(rows).toContainEqual({ id: "L11b", marks: "U" });
		expect(rows).toContainEqual({ id: "I6c", marks: "ET, U" });
		expect(rows).toContainEqual({ id: "W10", marks: "" });
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("has a test or a lane for every row, and every named test exists", () => {
		const problems = rows.map((row) => coverageProblem(row, CASES[row.id], source)).filter(Boolean);
		expect(problems).toEqual([]);
	});

	it("leaves no row open", () => {
		const open = Object.entries(CASES)
			.filter(([, c]) => (Array.isArray(c) ? c : [c]).some((e) => e !== "here" && "open" in e))
			.map(([id]) => id);
		expect(open).toEqual([]);
	});

	it("names no row the design doc does not have", () => {
		expect(Object.keys(CASES).filter((id) => !ids.includes(id))).toEqual([]);
	});

	it("names the case when a row has no test or a harness row names no harness test", () => {
		const none = () => null;
		const spec = { spec: "e2e/x.spec.ts", title: "I2: a fling" };
		const unit = { id: "M6", marks: "U" };
		const harness = { id: "I2", marks: "ET" };
		expect(coverageProblem({ id: "L99", marks: "U" }, undefined, none)).toMatch(/^L99 has no test/);
		expect(coverageProblem(harness, spec, none)).toBe(
			"I2 names e2e/x.spec.ts, which does not exist",
		);
		expect(coverageProblem(harness, spec, () => 'test("I1: a wheel")')).toBe(
			'I2 names "I2: a fling", not a running test in e2e/x.spec.ts',
		);
		expect(coverageProblem(harness, spec, () => 'test.skip("I2: a fling")')).toMatch(
			/not a running test/,
		);
		expect(coverageProblem(harness, spec, () => '// test("I2: a fling")')).toMatch(
			/not a running test/,
		);
		expect(coverageProblem(unit, "here", () => 'it("M7: x")')).toMatch(/^M6 has no test titled/);
		expect(coverageProblem({ id: "I2", marks: "U, E" }, "here", () => 'it("I2: x")')).toBe(
			"I2 is marked U, E and names no harness test or lane",
		);
		expect(coverageProblem(unit, spec, () => 'test("I2: a fling")')).toBe(
			"M6 is marked U and names no unit test",
		);
		expect(
			coverageProblem(
				harness,
				{ test: "e2e/x.spec.ts", title: "I2: a fling" },
				() => 'test("I2: a fling")',
			),
		).toBe("I2 names e2e/x.spec.ts as the wrong kind of test");
		const appRow = { id: "N10", marks: "E, EA" };
		expect(coverageProblem(appRow, spec, () => 'test("I2: a fling")')).toBe(
			"N10 is marked E, EA and names no e2e-app spec",
		);
		expect(
			coverageProblem(
				appRow,
				[spec, { spec: "e2e-app/x.spec.ts", title: "N10: a pull" }],
				() => 'test("I2: a fling") test("N10: a pull")',
			),
		).toBeNull();
		expect(
			coverageProblem(harness, { spec: "e2e-apps/x.spec.ts", title: "I2: a fling" }, () => ""),
		).toBe("I2 names e2e-apps/x.spec.ts as the wrong kind of test");
		const lane = { lane: "page-jump", ticket: "LESE-103.7" } as unknown as CaseCoverage;
		expect(coverageProblem(harness, lane, none)).toBe(
			"I2 names the page-jump lane, not a test in it",
		);
		expect(coverageProblem(harness, { open: "", ticket: "LESE-1" }, none)).toBe(
			"I2 is open without a ticket and why",
		);
		expect(coverageProblem(harness, { open: "no test yet", ticket: "LESE-1" }, none)).toBeNull();
		const rule = { test: "src/x.test.ts", title: "I2: a fling", rule: "no layout decides it" };
		const plain = { id: "I2", marks: "U, E" };
		expect(coverageProblem(plain, rule, () => 'it("I2: a fling")')).toBeNull();
		expect(coverageProblem(harness, rule, () => 'it("I2: a fling")')).toBe(
			"I2 is marked ET and names no harness test or lane",
		);
		expect(coverageProblem({ id: "I2", marks: "E-1fps" }, rule, () => 'it("I2: a fling")')).toBe(
			"I2 is marked E-1fps and names no harness test or lane",
		);
		expect(coverageProblem(plain, { ...rule, rule: "" }, () => 'it("I2: a fling")')).toBe(
			"I2 lets a unit test stand in for a harness without why",
		);
		expect(
			coverageProblem(
				harness,
				{ test: "src/x.test.ts", title: "I2: a fling" },
				() => 'it("I2: a fling")',
			),
		).toBe("I2 is marked ET and names no harness test or lane");
		const row = { test: "src/x.test.ts", title: "RSVP playing", row: true } as const;
		expect(coverageProblem(unit, row, () => 'it.each([["RSVP playing", 1]])("%s")')).toBeNull();
		expect(coverageProblem(unit, row, () => 'it.skip.each([["RSVP playing", 1]])("%s")')).toMatch(
			/not a row of a running it.each/,
		);
	});
});
