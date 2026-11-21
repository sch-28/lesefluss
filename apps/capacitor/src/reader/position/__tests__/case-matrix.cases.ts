/**
 * Where each row of the §17 case matrix (docs/reader-position-design/part-3.md)
 * is tested. case-matrix-coverage.test.ts fails on a row with no entry, on an
 * entry whose test is missing, and on a row whose Test column asks for a unit
 * (U) or harness (E…) test that its entries do not give.
 */
export type CaseCoverage =
	/** A test titled `"<ID>: …"` in case-matrix.test.ts. */
	| "here"
	/** A unit test, by file (from apps/capacitor) and the start of its title; with `row`, the first cell of an `it.each` row. */
	| { test: string; title: string; row?: true }
	/** A harness test, by spec file (from apps/capacitor) and the start of its title. */
	| { spec: string; title: string }
	/** A lane that is not built yet, with the ticket that builds it. */
	| { lane: "page-jump" | "lifecycle" | "device"; ticket: string }
	/** Not reachable until the ticket wires the new reader to this part of the app. */
	| { owner: string; why: string }
	/** The row tests a part of the old design the new one does not have. */
	| { none: string };

const SCROLL_LANE = "e2e/position/scroll-lane.spec.ts";
const PROPERTIES = "src/reader/position/__tests__/properties.test.ts";
const PENDING = "src/services/pending-position.test.ts";
const REGISTER = "src/services/db/__tests__/reader-position-register.test.ts";
const STAMPS = "src/services/db/__tests__/server-clock-stamps.test.ts";
const EXTERNAL = "src/pages/reader/external-position.test.ts";

const scroll = (title: string): CaseCoverage => ({ spec: SCROLL_LANE, title });
const property = (id: string): CaseCoverage => ({ test: PROPERTIES, title: `${id}:` });
const pageJump: CaseCoverage = { lane: "page-jump", ticket: "LESE-103.7" };
const lifecycle: CaseCoverage = { lane: "lifecycle", ticket: "LESE-103.8" };
const device: CaseCoverage = { lane: "device", ticket: "LESE-134.3" };
const shell = (why: string): CaseCoverage => ({ owner: "LESE-92.13", why });
const owners = (why: string): CaseCoverage => ({ owner: "LESE-92.7", why });
const input = (why: string): CaseCoverage => ({ owner: "LESE-92.6", why });

const each = (ids: string[], coverage: CaseCoverage | CaseCoverage[]) =>
	Object.fromEntries(ids.map((id) => [id, coverage]));

export const CASES: Record<string, CaseCoverage | CaseCoverage[]> = {
	...each(["L11b", "L11e", "L11f", "L11g", "L16b", "M10", "I14f", "I14g"], "here"),

	L6b: ["here", lifecycle],
	L11: ["here", lifecycle],
	L11d: ["here", lifecycle],
	N13c: ["here", lifecycle],
	...each(
		["M6", "M7", "M9", "I14b", "I14e", "I20", "I22", "I24", "I25"],
		[
			"here",
			owners("the app's RSVP and voice views reach the controller once the new reader hosts them"),
		],
	),
	I2i: ["here", scroll("I2i: a finger that rests over 3 s mid-drag")],
	I12b: ["here", scroll("I12b: a move too fast to be reading")],
	I13: ["here", scroll("I13: rapid input")],
	I2m: ["here", input("a missed touchend and a scrollbar drag come from the input routing there")],
	I6c: ["here", pageJump],
	I12c: ["here", pageJump],
	N20: ["here", pageJump],
	N1b: ["here", scroll("N5: a font reflow during a fling")],

	L11c: [
		{ test: PENDING, title: "recovers a pending word that is newer than the DB row" },
		lifecycle,
	],
	L19b: [
		{ test: PENDING, title: "does not resurrect a stale fallback once the DB has caught up" },
		lifecycle,
	],
	L20: [
		{
			test: REGISTER,
			title: "marks the book finished the first time the position crosses the end",
		},
		device,
	],
	L21: [
		{
			test: "src/services/db/__tests__/book-merge-apply.test.ts",
			title: "keeps a position the reader saved between the snapshot and the merge",
		},
		lifecycle,
	],
	I21: { test: "src/reader/position/__tests__/owners.test.ts", title: "owner: view (ac-1)" },
	N10b: [
		{ test: EXTERNAL, title: "a reader that moved", row: true },
		shell("a pull reaches the controller through the reader shell"),
	],
	N10e: [
		{ test: EXTERNAL, title: "RSVP playing", row: true },
		shell("a pull reaches the controller through the reader shell"),
	],
	N10f: [
		{ test: EXTERNAL, title: "this device's own write", row: true },
		shell("a pull reaches the controller through the reader shell"),
	],
	N10g: [
		{
			test: REGISTER,
			title: "a pull and a reader write in either order end with the newest revision",
		},
		shell("a pull reaches the controller through the reader shell"),
	],
	N10h: [
		{
			test: EXTERNAL,
			title: "lets a newer row from another device reach a reader whose clock ran ahead",
		},
		shell("a pull reaches the controller through the reader shell"),
	],
	N10i: { test: STAMPS, title: "never moves a stamp below 0" },
	N16: { test: STAMPS, title: "stamps an offline delete and a fetched chapter with server time" },

	I1: scroll("I1: a wheel burst"),
	I2: scroll("I2: a touch fling"),
	I2b: scroll("I2b: a drag held"),
	I2d: scroll("I2d: a touchcancel mid-fling"),
	I2e: scroll("I2e: a tap that stops a fling"),
	I2f: scroll("I2f: catch-and-flick"),
	N5: scroll("N5: a font reflow during a fling"),
	N6: scroll("N6, N11, N12: growth above the top line during a fling"),
	N11: scroll("N6, N11, N12: growth above the top line during a fling"),
	N12: scroll("N6, N11, N12: growth above the top line during a fling"),
	N7: scroll("N7, C7: 1 fps from mid-book"),
	C7: scroll("N7, C7: 1 fps from mid-book"),
	N15: scroll("N15: an idle prepend while browsing"),

	...each(
		[
			"L1",
			"L2",
			"L2n",
			"L3",
			"L5",
			"L5b",
			"L6",
			"L7",
			"L8",
			"L9",
			"L10",
			"L10b",
			"L12",
			"L13",
			"L14",
			"L18",
			"L19",
			"L19c",
			"L19d",
			"L19e",
			"L19f",
			"N18",
			"N19",
			"N19b",
			"N19c",
			"N22",
			"P12",
		],
		lifecycle,
	),
	...each(
		[
			"L2p",
			"M4",
			"M8",
			"I3",
			"I3b",
			"I3c",
			"I3d",
			"I5",
			"I6",
			"I6b",
			"I7",
			"I8",
			"I9",
			"I10",
			"I11",
			"I12",
			"I17",
			"I18",
			"I18b",
			"N1",
			"N2",
			"N3",
			"N4",
			"N8",
			"C1",
			"C2",
			"C3",
			"C3p",
			"C3p2",
			"C3p3",
			"C3q",
			"C3r",
			"C4",
			"C5",
			"C6",
		],
		pageJump,
	),
	...each(["L15", "L16", "L17", "I2c", "I2g", "I2h", "I2k", "I2l", "I14d", "I18c"], device),

	...each(
		["M1", "M2", "M3", "M5", "I14", "I14c", "I15", "I19", "N13", "N13b", "N13d", "N13f", "N14"],
		owners("RSVP and the voice reach the controller once the new reader hosts them"),
	),
	I14h: owners("the native stopped event is ordered by the voice bridge"),
	I23: owners("a dead voice session is found by the voice bridge"),
	...each(
		[
			"I16",
			"I16b",
			"I16c",
			"I16d",
			"N10",
			"N10c",
			"N10d",
			"N10j",
			"N10k",
			"N10l",
			"N10m",
			"N10n",
			"N10o",
			"N10p",
			"N10q",
			"N13e",
			"N17",
		],
		shell("sync pulls, BLE and the revision swap reach the controller through the reader shell"),
	),
	...each(
		["I2j", "I4", "I4b", "I4c", "I4d", "N9"],
		input("pointer, scrollbar and selection input are routed to the layouts there"),
	),
	L22: { none: "runUnit was never built; the save writer has one write in flight instead" },

	...Object.fromEntries(
		["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10", "P11"].map((id) => [
			id,
			property(id),
		]),
	),
	...Object.fromEntries(
		["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8", "W9"].map((id) => [id, property(id)]),
	),
	W10: { none: "the new intent model has no tail reopen: a content change re-seeks the kept word" },
};
