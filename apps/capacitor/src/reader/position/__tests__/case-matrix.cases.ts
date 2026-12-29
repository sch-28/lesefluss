/**
 * Where each row of the §17 case matrix (docs/reader-position-design/part-3.md)
 * is tested; case-matrix-coverage.test.ts checks each entry against the row's Test column.
 */
export type CaseCoverage =
	/** A test titled `"<ID>: …"` in case-matrix.test.ts. */
	| "here"
	/**
	 * A unit test, by file (from apps/capacitor) and the start of its title; with `row`, the first cell of an `it.each` row.
	 * `rule` says why no layout, scroll or lifecycle event can change the row's outcome, so the unit also stands in for its E mark.
	 */
	| { test: string; title: string; row?: true; rule?: string }
	/** A browser test, by spec file (from apps/capacitor; e2e-app/ for the real-server lane) and the start of its title. */
	| { spec: string; title: string }
	/** Only a real device shows it; the ticket's device pass checks it. */
	| { lane: "device"; ticket: string }
	/** No running test proves the row yet; the ticket writes it. The coverage test fails while one is left. */
	| { open: string; ticket: string }
	/** The row tests a part of the old design the new one does not have. */
	| { none: string };

const SCROLL_LANE = "e2e/position/scroll-lane.spec.ts";
const STRIP_VIEW = "src/reader/__tests__/strip-view-position.test.ts";
const PAGE_JUMP_LANE = "e2e/position/page-jump-lane.spec.ts";
const LIFECYCLE_LANE = "e2e/position/lifecycle-lane.spec.ts";
const PLAYBACK = "e2e/position/playback.spec.ts";
const JUMPS = "e2e/position/jumps.spec.ts";
const HERE = "src/reader/position/__tests__/case-matrix.test.ts";
const SESSION = "src/reader/__tests__/reader-session.test.ts";
const PDF_PAGES = "src/reader/__tests__/pdf-page-view-position.test.ts";
const PDF_SHELL = "src/reader/__tests__/reader-pdf-pages.test.tsx";
const PDF_PAGES_SPEC = "e2e/reader-pdf-pages.spec.ts";
const INIT = "src/services/db/__tests__/init-reset.test.ts";
const RECONCILE = "src/services/db/__tests__/start-reconcile.test.ts";
const PROPERTIES = "src/reader/position/__tests__/properties.test.ts";
const PENDING = "src/services/pending-position.test.ts";
const REGISTER = "src/services/db/__tests__/reader-position-register.test.ts";
const STAMPS = "src/services/db/__tests__/server-clock-stamps.test.ts";
const EXTERNAL = "src/pages/reader/external-position.test.ts";
const PAIRED = "src/reader/__tests__/use-paired-device.test.tsx";
const FOREIGN = "e2e/position/foreign-scroll.spec.ts";
const CONTROLLER_TESTS = "src/reader/position/__tests__/controller.test.ts";
const INPUT_LANE = "e2e/position/input-lane.spec.ts";
const MOUSE_LANE = "e2e/position/mouse-lane.spec.ts";
const SCROLL_INPUT = "src/reader/layouts/__tests__/scroll-input.test.ts";
const SAMPLE_ANCHOR = "src/reader/layouts/__tests__/sample-anchor.test.ts";
const ATTACH_INPUT = "src/reader/input/__tests__/attach-input.test.ts";
const WORD_AT_POINT = "src/reader/input/__tests__/word-at-point.test.ts";
const PAGE_MAPS = "src/services/page-maps/__tests__/page-maps.test.ts";
const UNMADE = "src/reader/position/__tests__/unmade-settles.test.ts";
const SAVE_WRITER = "src/reader/position/__tests__/save-writer.test.ts";
const PAGE_BOOK_SYNC = "src/services/sync/__tests__/page-book-sync.test.ts";
const PAGE_BOOK_PULL = "src/services/sync/__tests__/page-book-pull.test.ts";

const scroll = (title: string): CaseCoverage => ({ spec: SCROLL_LANE, title });
const input = (title: string): CaseCoverage => ({ spec: INPUT_LANE, title });
const mouse = (title: string): CaseCoverage => ({ spec: MOUSE_LANE, title });
const property = (id: string): CaseCoverage => ({ test: PROPERTIES, title: `${id}:` });
const pageJump = (title: string): CaseCoverage => ({ spec: PAGE_JUMP_LANE, title });
const lifecycle = (title: string): CaseCoverage => ({ spec: LIFECYCLE_LANE, title });
const device: CaseCoverage = { lane: "device", ticket: "LESE-134.3" };

const WRITER =
	"the save writer orders these saves and the DB layer applies them; no layout, scroll or lifecycle event takes part";
const OWNERS =
	"RSVP and the voice reach the controller only through its owner calls, which the unit drives as the playback bridges do; the layout shows the word the controller holds (playback.spec P1-P5)";
const SHELL =
	"the shell decides a row from the row, the controller's word and the writer; a landing it starts is a controller navigate, which the jump lane covers";
const SEED =
	"the seed is chosen before any view exists; the first seek shows it, as the reopen lanes check";
const STARTUP =
	"initDb restores the mirror and reconciles the entries before it resolves, and DatabaseProvider renders the app only after that: no reader, sync or BLE event exists yet";
const SWAP =
	"a view swap or unmount is detach then attach on the controller, and useLayoutView detaches before it destroys the layout; a double mount can attach a view over one still attached; the unit's view stands in for the scroll layout, and one whose seek scrolls nothing for the page layout";
const SUSPEND =
	"onSuspend listens to the pagehide, visibilitychange and App pause events the browser and Capacitor fire; the flush needs no view once no gesture is open (L6)";
const CONTROLLER =
	"the controller decides it from its own press, timer and browse state; the layouts only report press, release and scroll, which the scroll lane drives";

const ruled = (file: string, title: string, rule: string): CaseCoverage => ({
	test: file,
	title,
	rule,
});
const here = (id: string, rule: string) => ruled(HERE, `${id}: `, rule);
const session = (title: string, rule = SHELL) => ruled(SESSION, title, rule);

const each = (ids: string[], coverage: CaseCoverage | CaseCoverage[]) =>
	Object.fromEntries(ids.map((id) => [id, coverage]));

export const CASES: Record<string, CaseCoverage | CaseCoverage[]> = {
	...each(["L11b", "L11e", "L11f", "L11g", "L16b", "M10", "I14f", "I14g"], "here"),

	L6b: here("L6b", SWAP),
	L11: ["here", lifecycle("L11: a tab killed mid-read")],
	L11d: [
		here("L11d", WRITER),
		session(
			"L11d:",
			"the grace registry hands the reopen the same session, its controller word and its writer's queue; no layout, scroll or lifecycle event takes part between leave and reopen, and the stale row the reopen brings is never read as a seed",
		),
	],
	N13c: here("N13c", SEED),
	...Object.fromEntries(
		["M6", "M7", "M9", "I14b", "I14e", "I20", "I22", "I24", "I25"].map((id) => [
			id,
			here(id, OWNERS),
		]),
	),
	M1: [here("M1", OWNERS), { spec: PLAYBACK, title: "P1:" }],
	M3: here("M3", OWNERS),
	I14: [here("I14", OWNERS), { spec: PLAYBACK, title: "P3:" }],
	I14c: here("I14c", OWNERS),
	I15: here("I15", OWNERS),
	I19: here("I19", OWNERS),
	M5: [lifecycle("M5: leaving while RSVP plays"), { spec: PLAYBACK, title: "P5:" }],
	M8: [here("M8", SWAP), here("M8, I16", SWAP)],
	M4: here("M4", SWAP),
	I2i: ["here", scroll("I2i: a finger that rests over 3 s mid-drag")],
	I12b: ["here", scroll("I12b: a move too fast to be reading")],
	I13: ["here", scroll("I13: rapid input")],
	I2m: here("I2m", CONTROLLER),
	I2n: { test: SCROLL_INPUT, title: "I2n:" },
	I2o: here("I2o", SWAP),
	I2p: [{ test: SCROLL_INPUT, title: "I2p:" }, input("I2p:")],
	I2q: { test: "src/reader/layouts/__tests__/scroll-speed.test.ts", title: "I2q:" },
	I5b: here("I5b", CONTROLLER),
	I26: "here",
	I27: "here",
	I5c: [{ test: WORD_AT_POINT, title: "I5c:" }, input("I5c:")],
	L11h: [here("L11h", WRITER), { test: SAVE_WRITER, title: "L11h:" }, session("L11h:")],
	L5c: session("L5c:"),
	I6c: [here("I6c", CONTROLLER), input("I6c:")],
	I12c: here("I12c", CONTROLLER),
	I12d: [
		here("I12d", CONTROLLER),
		{ test: "src/pages/reader/__tests__/browse-controller.test.ts", title: "I12d:" },
	],
	I12e: [
		{ test: "src/reader/__tests__/reader-anchors.test.tsx", title: "I12e:" },
		{ lane: "device", ticket: "LESE-277" },
	],
	N20: [here("N20", CONTROLLER), { spec: FOREIGN, title: "N20:" }],
	N1b: ["here", scroll("N5: a font reflow during a fling")],
	N1c: [
		{
			test: "src/reader/__tests__/reader-shell-features.test.tsx",
			title: "relays out on a Columns or Text width change and saves nothing",
		},
		{ spec: "e2e/reader-wide-layout.spec.ts", title: "N1c: page layout at " },
		{ spec: "e2e/reader-wide-layout.spec.ts", title: "N1c: scroll layout at " },
	],
	N3b: pageJump("N3b: a resize across the Auto threshold"),
	I5: ["here", input("I5:"), { test: "src/reader/__tests__/reader-shell.test.tsx", title: "I5:" }],
	I6: [
		{ spec: JUMPS, title: "J3:" },
		{ spec: JUMPS, title: "I6:" },
	],
	I6d: [
		here("I6d", CONTROLLER),
		{ test: SAMPLE_ANCHOR, title: "I6d:" },
		{ spec: JUMPS, title: "I6d:" },
	],
	I7: { spec: JUMPS, title: "J1:" },

	L5: lifecycle("L5, L5b, L14: a remount within the grace period"),
	L5b: lifecycle("L5, L5b, L14: a remount within the grace period"),
	L14: lifecycle("L5, L5b, L14: a remount within the grace period"),
	L9: [here("L6, L9", SUSPEND), session("L9:", SUSPEND)],
	L13: session("L13:", SEED),
	L11c: [
		ruled(PENDING, "L11c: is recovered after a lastRead-only write", SEED),
		{ test: PENDING, title: "L11c: is never recovered over a stored position" },
		{
			test: STAMPS,
			title: "L11c: a word the reader could not save is still recovered after a chapter commit",
		},
		session("L11c:", SEED),
	],
	L19: [
		{ test: INIT, title: "takes in the positions the native mirror kept" },
		{ test: INIT, title: "L19:" },
		ruled(RECONCILE, "L19:", STARTUP),
		device,
	],
	L19b: ruled(PENDING, "does not resurrect a stale fallback once the DB has caught up", STARTUP),
	L19c: { test: RECONCILE, title: "L19c:" },
	L19e: [
		{ test: "src/contexts/__tests__/database-states.test.tsx", title: "L19e:" },
		{ test: INIT, title: "L19e:" },
	],
	L19f: { test: INIT, title: "L19f:" },
	L18: {
		none: "there is no pendingExternal: the reader decides each row when it arrives (N10 family)",
	},
	L20: [
		{
			test: REGISTER,
			title: "never finishes the book on its own, even on the last word",
		},
		device,
	],
	L21: ruled(
		"src/services/db/__tests__/book-merge-apply.test.ts",
		"keeps a position the reader saved between the snapshot and the merge",
		WRITER,
	),
	I21: { test: "src/reader/position/__tests__/owners.test.ts", title: "owner: view (ac-1)" },
	P12: [
		{ test: PENDING, title: "is no source on its own: a copy older than the row is never taken" },
		{ test: PENDING, title: "does not resurrect a stale fallback once the DB has caught up" },
	],

	N10: [
		session("N10, N10c, N10j:"),
		{ spec: "e2e/position-external.spec.ts", title: "N10:" },
		{ spec: "e2e/reader-flows.spec.ts", title: "N10:" },
		{ spec: "e2e-app/position-sync.spec.ts", title: "N10:" },
	],
	N10c: session(
		"N10c:",
		"the session's external follow decides before any view exists; attaching a view only seeks to the kept word, so no layout or scroll can change what was adopted or written",
	),
	N10j: session("N10, N10c, N10j:"),
	N10b: [{ test: EXTERNAL, title: "a reader that moved", row: true }, session("N10b, N10m, N10p:")],
	N10m: session("N10b, N10m, N10p:"),
	N10p: { test: SESSION, title: "N10b, N10m, N10p:" },
	N10d: session("N10d:"),
	N10e: [
		{ test: EXTERNAL, title: "RSVP playing", row: true },
		session(
			"N10e:",
			"the follow waits on the controller's inGesture and onGestureEnd, which the scroll lane drives from real presses, scrolls and releases (I2b, L6)",
		),
	],
	N10f: [{ test: EXTERNAL, title: "this device's own write", row: true }, session("N10f:")],
	N10g: ruled(
		REGISTER,
		"a pull and a reader write in either order end with the newest revision",
		WRITER,
	),
	N10h: [
		{
			test: EXTERNAL,
			title: "lets a newer row from another device reach a reader whose clock ran ahead",
		},
		{ spec: "e2e-app/position-sync.spec.ts", title: "N10h:" },
	],
	N10i: { test: STAMPS, title: "never moves a stamp below 0" },
	N10k: { test: SESSION, title: "N10k:" },
	N10r: {
		spec: "e2e/position-external.spec.ts",
		title: "a reader that moved again since its save keeps its position",
	},
	N10s: [
		session("N10s:"),
		{ spec: "e2e/position-external.spec.ts", title: "moving on after an adopt ends its Undo" },
	],
	N10t: [
		{ test: UNMADE, title: "N10t:" },
		{ test: "src/reader/__tests__/playback-bridges.test.ts", title: "N10t:" },
		{ test: SESSION, title: "N10t:" },
		{ spec: "e2e/position-external.spec.ts", title: "RSVP paused after playing" },
		{ spec: "e2e/position-external.spec.ts", title: "a reader playing RSVP writes its own word" },
	],
	N23: [
		{ test: UNMADE, title: "N23:" },
		{ test: "src/reader/layouts/__tests__/scroll-input.test.ts", title: "N23:" },
		{
			spec: "e2e/position-end-of-book.spec.ts",
			title: "a scroll that doesn't move the view near the end",
		},
		{
			spec: "e2e/position-end-of-book.spec.ts",
			title: "scrolling up and straight back to the end",
		},
		{
			spec: "e2e/position-end-of-book.spec.ts",
			title: "a 1px clamp followed by the keyboard opening near the end",
		},
	],
	N24t: { test: UNMADE, title: "N24t:" },
	N24w: { test: UNMADE, title: "N24w:" },
	N24c: { test: UNMADE, title: "N24c:" },
	C11: { test: SAMPLE_ANCHOR, title: "C11:" },
	C12: { test: "src/reader/pages/__tests__/use-page-pointers.test.tsx", title: "C12:" },
	C12b: { test: STRIP_VIEW, title: "C12b:" },
	C12c: { test: "src/reader/__tests__/reader-pdf-pages.test.tsx", title: "C12c:" },
	N24: [
		{ test: UNMADE, title: "N24:" },
		{ test: "src/reader/layouts/__tests__/scroll-input.test.ts", title: "N24:" },
		{ test: "src/reader/__tests__/strip-view-position.test.ts", title: "N24:" },
		{
			spec: "e2e/position-settle-paragraph-start.spec.ts",
			title: "scrolling away and settling back on the saved word saves nothing",
		},
		{
			spec: "e2e/read-aloud-position.spec.ts",
			title: "paused, a wheel and a leave before the scroll comes to rest",
		},
	],
	N25: [
		{ test: UNMADE, title: "N25:" },
		{
			spec: "e2e/read-aloud-position.spec.ts",
			title: "playing, a scroll the reader didn't make keeps the view following the voice",
		},
	],
	N26: [
		{ test: UNMADE, title: "N26:" },
		{ test: "src/reader/layouts/__tests__/page-move.test.ts", title: "N26:" },
		{ test: "src/reader/layouts/__tests__/page-turn-report.test.ts", title: "N26:" },
		{ test: "src/reader/shell/__tests__/view-moves.test.ts", title: "N26:" },
		{
			spec: "e2e/page-mode-turn-after-jump.spec.ts",
			title: "a BLE position arriving while a turn is still sliding wins over the turn",
		},
	],
	N26r: session("N26r:"),
	N26t: session("N26t:"),
	N10u: session("N10u:"),
	N10v: { test: SAVE_WRITER, title: "N10v:" },
	N10w: [
		{ test: SAVE_WRITER, title: "N10w:" },
		{ test: SESSION, title: "N10w:" },
	],
	N10x: { test: SAVE_WRITER, title: "N10x:" },
	N10l: session("N10l, N10o:"),
	N10o: session("N10l, N10o:"),
	N10n: { test: SESSION, title: "N10n:" },
	N10q: { test: SESSION, title: "N10q:" },
	N16: { test: STAMPS, title: "N16: commitChapter writes lastRead device-local" },
	I16: [
		session("I16, I16d, N17:"),
		session("I16:"),
		{ test: PAIRED, title: "I16, N17:" },
		{ test: HERE, title: "M8, I16: " },
		{ spec: PLAYBACK, title: "I16: an RSVP stop with a paired device further ahead" },
		device,
	],
	I16v: session("I16v:"),
	I16b: session("I16b:"),
	I16c: { test: SESSION, title: "I16c:" },
	I16d: { test: SESSION, title: "I16, I16d, N17:" },
	N17: [
		session("I16, I16d, N17:"),
		{ test: PAIRED, title: "I16, N17:" },
		{ test: PAIRED, title: "N17:" },
	],
	N19: ruled(
		"src/contexts/__tests__/database-states.test.tsx",
		"offers to use the library here when another tab holds it, and claims it",
		"the takeover screen is a DatabaseProvider state shown before any DB opens; no reader, layout or scroll exists yet",
	),
	N19b: {
		none: "known 3.0 limit (exit checklist): acquireOwnership has no steal and no fence, so a frozen tab cannot be taken over by 'Use it here' and the user closes that tab; the cooperative handover is N19c's",
	},
	N19c: ruled(
		"src/pages/reader/__tests__/position-write.test.ts",
		"N19c:",
		"the claim is cooperative: letGo waits for settled saves, a save after the close rejects and keeps its pending entry, and the claiming tab's start reconcile writes it by CAS over an older row only; no layout or scroll takes part",
	),
	N13e: {
		none: "the writer has no remap: a content swap opens a new session, whose key carries the content revision",
	},
	N13f: { none: "native read-aloud records carry no fingerprint in the new reader" },
	N18: { none: "the new intent model has no tail reopen, as W10" },
	N22: { none: "the new reader sends no position_rev_regression telemetry" },
	...each(["C3p", "C3p2", "C3p3", "C3q"], {
		none: "known 3.0 limit (exit checklist): the new page layout keeps no figure-page hint, so a figure page reopens on the page holding its anchor word, not on the figure page",
	}),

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

	L2n: [lifecycle("L2n: reopened in a fresh page"), scroll("L2, L2n: a saved word reopened")],
	I3d: [
		pageJump("I3d: 20 turns forward and back"),
		pageJump("I3d: arrow, page and space keys"),
		device,
	],
	I3e: [
		pageJump("I3e: a swipe left and right"),
		{
			test: "src/reader/input/__tests__/attach-input.test.ts",
			title: "a drag after the long press",
		},
	],
	N1: [
		pageJump("N1, N3: font size, window size and rotation"),
		scroll("N1, N2, N3, N4: text settings"),
	],
	N1d: {
		spec: "e2e/scroll-mode-appearance-anchor.spec.ts",
		title: "after a fresh load with custom reader settings, a step down keeps the settled word",
	},
	N3: [
		pageJump("N1, N3: font size, window size and rotation"),
		scroll("N1, N2, N3, N4: text settings"),
	],
	I17: [
		{ spec: JUMPS, title: "I17: a contents jump, then a quick scroll" },
		{ spec: JUMPS, title: "I17, J2: a search jump, then reading on" },
		{ spec: JUMPS, title: "I17: a search jump, then Read from here" },
		{ spec: JUMPS, title: "I17, M7: a jump, then an RSVP or a Listen start" },
		pageJump("I17: in page mode a jump, then quick turns"),
		pageJump("I17: in page mode a jump, then turns at reading pace"),
	],
	I3c: [
		pageJump("I3c: during a jump's landing at 1 fps"),
		pageJump("I3c: a wheel during a Go there landing"),
		pageJump("I3c: in page mode a turn right after a Go there landing"),
	],
	M2: ruled(
		"src/reader/__tests__/reader-playback.test.tsx",
		"M2:",
		"reader-chrome's goToWord leaves RSVP and calls api.goToWord, which browses from the old word; the layout only seeks to the kept word and reports nothing that saves without a user settle",
	),
	I9: [
		ruled(
			"src/pages/library/__tests__/book-detail-frame.test.tsx",
			"I9:",
			"the jump is written on book detail before any reader exists (writeOutsidePosition, then navigate); the reader seeds from that row like every open, so no reader layout, scroll or lifecycle event takes part",
		),
		{ test: "src/pages/reader/__tests__/position-write.test.ts", title: "I9:" },
	],
	I14h: ruled(
		"src/pages/reader/__tests__/use-read-aloud.test.tsx",
		"I14h:",
		"native progress and state events share one bridge queue, so the spoken words arrive before the stopped event, which ends the session and saves; the resume handler then finds no session; no layout or scroll takes part",
	),
	I23: [{ test: "src/reader/__tests__/playback-bridges.test.ts", title: "I23:" }, device],
	N13: ruled(
		"src/pages/reader/__tests__/use-rsvp-engine-rebuild.test.tsx",
		"N13:",
		"the engine keeps its stream on a new WordIndex object of the same words inside its word-stream effect; RSVP has no scroll layout while playing and its paused scrub moves only on scroll events, which a refetch does not cause",
	),
	N13b: ruled(
		"src/reader/__tests__/reader-shell.test.tsx",
		"N13b:",
		"no swap reaches an open reader: sync intake defers a held book and takes the new revision with its remapped row once the last hold goes (revision-intake.ts), and the book upgrade refuses a held book; the unit proves the new reader holds, the classic reader held before",
	),
	N13d: { test: "src/reader/__tests__/reader-playback.test.tsx", title: "N13d:" },
	N14: [
		{ spec: "e2e/rsvp-band-layout.spec.ts", title: "N14:" },
		{ spec: "e2e/reader-flows.spec.ts", title: "N14:" },
	],
	C3r: { test: SAMPLE_ANCHOR, title: "C3r:" },
	L19d: ruled(RECONCILE, "L19d:", STARTUP),

	L1: [
		scroll("L1: opening at word 0 on the chapter heading"),
		scroll("L1: opening at word 0 of a book with a cover"),
		pageJump("L1, C6: opening at word 0"),
	],
	C6: [scroll("C6: an empty or a two-word book"), pageJump("L1, C6: opening at word 0")],
	L2: scroll("L2, L2n: a saved word reopened"),
	L2p: pageJump("L2p: a turned-to page reopened"),
	L3: scroll("C1, L3: at the book's end"),
	C1: scroll("C1, L3: at the book's end"),
	L6: [here("L6, L9", SWAP), scroll("L6: an unmount mid-fling")],
	L7: lifecycle("L7, L8, L10: leaving ×3 without moving"),
	L8: [lifecycle("L7, L8, L10: leaving ×3 without moving"), scroll("L8: leaving within 500 ms")],
	L10: lifecycle("L7, L8, L10: leaving ×3 without moving"),
	L10b: lifecycle("L10b: a page frozen right after a read"),
	I3: scroll("I3: scroll keys save the word at each rest"),
	I3b: scroll("I3b: a key that scrolls nothing"),
	I6b: scroll("I6b: a jump during a fling's momentum"),
	I8: scroll("I8: a highlight or a glossary jump"),
	I10: lifecycle("I10: a scrub drag released on the bar"),
	I12: [here("I12", CONTROLLER), pageJump("I12: in page mode a jump browses")],
	N2: scroll("N1, N2, N3, N4: text settings"),
	N4: scroll("N1, N2, N3, N4: text settings"),
	N8: scroll("N8: a fractional font size at a 2.625 device pixel ratio"),
	C5: scroll("C5: a 3000-word paragraph reopened"),
	I18: [
		{ test: CONTROLLER_TESTS, title: "I18:" },
		{ spec: FOREIGN, title: "I18: a focus that scrolls more than half a screen" },
		{ spec: FOREIGN, title: "I18: a late figure above, a face swap" },
	],
	I18b: [
		{ test: CONTROLLER_TESTS, title: "I18b:" },
		{ spec: FOREIGN, title: "I18b: a focus that scrolls under half a screen" },
	],
	I18d: [
		{ test: CONTROLLER_TESTS, title: "I18d:" },
		{
			test: "src/reader/position/__tests__/position-fuzz.test.ts",
			title: "holds for LESE-324's sequence",
		},
	],
	I18e: [
		{ test: CONTROLLER_TESTS, title: "I18e:" },
		{
			test: "src/reader/position/__tests__/position-fuzz.test.ts",
			title: "holds for LESE-325's rewrap",
		},
	],
	N24d: [
		{ test: CONTROLLER_TESTS, title: "N24d:" },
		{
			test: "src/reader/position/__tests__/position-fuzz.test.ts",
			title: "holds for LESE-325's own scroll",
		},
	],
	L12: ruled(
		"src/reader/__tests__/reader-media.test.tsx",
		"L12:",
		"the two chapters are separate book rows and separate sessions (the session key carries the book id): the left one saves by its settle, the opened one seeds from its own row; no layout or scroll of one can write the other's row",
	),
	I11: ruled(
		"src/reader/__tests__/reader-media.test.tsx",
		"I11:",
		"moving on is decided by useChapterAutoAdvance's guards alone; settles and RSVP's end only ask it to advance, so no layout or scroll event can add a second navigation",
	),
	C2: [
		{ test: SAMPLE_ANCHOR, title: "C2:" },
		input("C2:"),
		{ spec: "e2e/position/chapter-title.spec.ts", title: "C2:" },
	],
	C3: input("C3:"),
	C4: input("C4:"),
	...each(["L15", "L16", "L17", "I2c", "I2g", "I2h", "I2k", "I2l", "I14d", "I18c"], device),
	I2j: [{ test: SCROLL_INPUT, title: "I2j:" }, input("I2j:")],
	I4: mouse("I4:"),
	I4b: [{ test: SCROLL_INPUT, title: "I4b:" }, mouse("I4b:")],
	I4c: [{ test: SCROLL_INPUT, title: "I4c:" }, mouse("I4c:"), device],
	I4d: [{ test: SCROLL_INPUT, title: "I4d:" }, mouse("I4d:")],
	N9: [input("N9:"), { spec: "e2e/reader-annotations.spec.ts", title: "N9:" }],
	N9b: [
		{ test: ATTACH_INPUT, title: "LESE-274: hold and move extends word by word" },
		{ test: ATTACH_INPUT, title: "LESE-274: once long-pressed, the finger's move cannot scroll" },
		{ test: ATTACH_INPUT, title: "LESE-274: a handle's drag moves that end only" },
		{ spec: "e2e/reader-annotations.spec.ts", title: "N9:" },
	],
	N9c: [
		{ test: ATTACH_INPUT, title: "LESE-274: a handle held at the edge turns too" },
		{
			spec: "e2e/renderer-decorations.spec.ts",
			title: "a selection held at the page edge turns the page",
		},
	],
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
	C8: [
		{ test: PAGE_MAPS, title: "C8: is stored under the book" },
		{
			test: "src/services/book-import/__tests__/commit-book.test.ts",
			title: "C8: links a PDF's pages",
		},
		{
			test: "src/reader/shell/__tests__/use-page-linking.test.tsx",
			title: "C8: says how far it is",
		},
	],
	C8b: [
		{ test: PAGE_MAPS, title: "C8b: is stale once" },
		{ test: PAGE_MAPS, title: "C8b: is rebuilt from the new text" },
	],
	C9: [
		{ test: PDF_PAGES, title: "C9: opens on the page" },
		{ spec: PDF_PAGES_SPEC, title: "C9: a PDF opens on its pages" },
	],
	C9b: [
		{ test: PDF_SHELL, title: "C9b: switching Pages, Text and back" },
		{ spec: PDF_PAGES_SPEC, title: "C9b: Pages, Text and back to Pages" },
	],
	C9c: { test: PDF_PAGES, title: "C9c: a relayout" },
	C9d: [
		{ test: PDF_PAGES, title: "C9d: a turn onto a linked page" },
		{ spec: PDF_PAGES_SPEC, title: "C9: a PDF opens on its pages" },
	],
	C9e: [
		{ test: PDF_PAGES, title: "C9e: a turn onto an unlinked page" },
		{ test: PDF_PAGES, title: "C9e: reopening with that page kept" },
		{ test: PDF_SHELL, title: "C9e: an unlinked page says the place stays" },
	],
	C9f: [
		{ test: PDF_PAGES, title: "C9f: turning back onto a linked page" },
		{ test: PDF_PAGES, title: "C9f: without a page map" },
	],
	C9g: [
		{ test: PDF_PAGES, title: "C9g: quick turns" },
		{ test: PDF_PAGES, title: "C9g: a jump browses" },
	],
	C9h: [
		{ test: PDF_PAGES, title: "C9h: a jump to a page" },
		{ test: PDF_PAGES, title: "C9h: a jump onto an unlinked page browses" },
		{ test: PDF_PAGES, title: "C9h: Read here on an unlinked page" },
		{ test: PDF_PAGES, title: "C9h: a jump away from an unlinked page" },
		{ test: PDF_PAGES, title: "C9h: with the voice holding the position" },
		{ test: PDF_PAGES, title: "C9h: a device's position adopted while" },
		{ test: PDF_PAGES, title: "C9h: turning on from an unlinked page" },
		{ test: PDF_SHELL, title: "C9h: a typed page shows" },
		{ test: PDF_SHELL, title: "C9h: the slider's arrow keys" },
		{ test: PDF_SHELL, title: "C9h: a slider drag" },
	],
	C9i: [
		{ test: PDF_SHELL, title: "C9i: zooming, a new fit and a resize" },
		{
			test: "src/reader/pages/__tests__/page-zoom.test.ts",
			title: "keeps the place in view across a resize",
		},
	],
	C9j: { test: PDF_SHELL, title: "C9j: a page number outside the book" },
	C9k: [
		{ test: "src/reader/__tests__/page-view-position.test.ts", title: "C9k: a page book's turns" },
		{ test: STRIP_VIEW, title: "C9k: in the paged view 40 rapid taps" },
		{
			test: "src/reader/shell/__tests__/book-finish.test.tsx",
			title:
				"a page book in the strip finishes on its last page; a one-page book only by Mark as finished",
		},
		{
			test: "src/reader/shell/__tests__/book-finish.test.tsx",
			title: "turning to the last page in Page view finishes nothing",
		},
	],
	C9l: [
		{ test: PAGE_BOOK_SYNC, title: "takes the later turn" },
		{ test: PAGE_BOOK_SYNC, title: "keeps a direction change made here" },
		{ test: PAGE_BOOK_SYNC, title: "takes a direction change made on the device behind" },
	],
	C9m: [
		{ test: PAGE_BOOK_SYNC, title: "none to a server that does not take page books" },
		{ test: PAGE_BOOK_SYNC, title: "never takes a word position for a page book" },
		{ test: PAGE_BOOK_SYNC, title: "never takes a page position for a book with text" },
		{ test: PAGE_BOOK_SYNC, title: "an older server's entry without the fields" },
	],
	C9n: [
		{ test: PAGE_BOOK_SYNC, title: "a well-formed one to a server that does" },
		{ test: PAGE_BOOK_SYNC, title: "leaves out a malformed fingerprint" },
		{
			test: "src/services/backup/__tests__/restore.test.ts",
			title: "restores a page book that sync would refuse",
		},
	],
	C9o: [
		{ test: PDF_PAGES, title: "C9o: a contents jump to a chapter" },
		{ test: PDF_PAGES, title: "C9o: a chapter on no linked page" },
		{ test: PDF_SHELL, title: "C9o: Contents lists the text's chapters" },
		{ test: PDF_SHELL, title: "C9o: without a page map" },
	],
	C9q: [
		{ test: "src/reader/__tests__/page-view-position.test.ts", title: "C9k: a page book's turns" },
		device,
	],
	C9r: [
		{
			test: "src/services/launch-route.test.ts",
			title: "reopens the book the reader showed, even with auto-open off",
		},
		device,
	],
	C9s: [
		{
			test: "src/services/__tests__/page-book-features.test.ts",
			title: "are each named by their page and open at it",
		},
		{
			test: "src/reader/__tests__/page-view-position.test.ts",
			title: "a jump browses there without saving, and Back returns to the kept page",
		},
	],
	C9t: [
		{
			test: "src/services/backup/__tests__/restore.test.ts",
			title: "brings a page book back as pages, its count and place intact",
		},
		{
			test: "src/services/sync/__tests__/page-book-pull.test.ts",
			title: "is added with its cover, page progress and finished state",
		},
		{
			test: "src/services/db/__tests__/word-count-backfill.test.ts",
			title: "never gives a page book a word count",
		},
	],
	C9u: [
		{
			test: "src/services/db/driver/__tests__/upgrade-from-2.2.test.ts",
			title: "applies every migration since 2.2 once and changes no row a 2.2 install holds",
		},
	],
	C9v: [
		{
			test: "src/services/book-import/__tests__/page-book-link.test.ts",
			title: "C9v: marks the deleted entry with the book it went into",
		},
		{
			test: PAGE_BOOK_SYNC,
			title: "C9v: a merged-away tombstone names the book it went into, the schema takes it",
		},
		{
			test: PAGE_BOOK_PULL,
			title: "C9v: carries the place and bookmarks read here into the kept book before it goes",
		},
		{ test: PAGE_BOOK_PULL, title: "C9v: carries into a kept book that arrives in the same pull" },
		{ test: PAGE_BOOK_PULL, title: "C9v: never moves the kept book back" },
	],
	C9w: [
		{
			test: PAGE_BOOK_SYNC,
			title: "C9w: no other entry names one, a word book's entry stays as it was",
		},
		{
			test: PAGE_BOOK_PULL,
			title: "C9w: carries nothing for a plain delete, another file or page count, or a word book",
		},
		{
			test: PAGE_BOOK_PULL,
			title: "C9w: a kept book deleted here stays deleted and gains nothing",
		},
		{
			test: PAGE_BOOK_PULL,
			title: "C9w: a kept book deleted on the server is removed here and gains nothing",
		},
		{ test: PAGE_BOOK_PULL, title: "C9w: a carry that fails keeps the copy for the next pull" },
		{ test: PAGE_BOOK_PULL, title: "C9w: a copy deleted here stays deleted and carries nothing" },
	],
	C9x: [
		{ test: STRIP_VIEW, title: "C9x: a scroll at rest saves" },
		{ test: STRIP_VIEW, title: "C9x: scrolled to the end saves the last page" },
		{ test: STRIP_VIEW, title: "C9x: the strip's own scroll" },
		{ test: STRIP_VIEW, title: "C9x: a size landing mid-scroll" },
		{ test: STRIP_VIEW, title: "C9x: on a strip no taller than the screen" },
		{ test: STRIP_VIEW, title: "C9x: a fling to the end and a close" },
		{ test: STRIP_VIEW, title: "C9x: a long look before a fling" },
		{ test: STRIP_VIEW, title: "C9x: reading on at the flung-to spot" },
		{ test: STRIP_VIEW, title: "a slow webtoon reader, a screen in 5 s", row: true },
		{ test: STRIP_VIEW, title: "C9x: a webtoon cut into short slices" },
		{ test: STRIP_VIEW, title: "C9x: a fling over six screens of short slices" },
		{ test: STRIP_VIEW, title: "C9x: zoomed in, a fast drag counts the screens" },
		{ test: STRIP_VIEW, title: "C9x: page sizes landing late move no place" },
		{ spec: "e2e/position/strip-browse.spec.ts", title: "C9x: a fling to the end and a close" },
		{ spec: "e2e/position/strip-browse.spec.ts", title: "C9x: reading on at the flung-to spot" },
		{ spec: "e2e/position/strip-browse.spec.ts", title: "C9x: scrolling at reading pace" },
	],
	C9y: [
		{ test: STRIP_VIEW, title: "C9y: opens at the saved page and permille" },
		{ test: STRIP_VIEW, title: "C9y: a relayout and a re-mount" },
		{ test: "src/reader/pages/__tests__/strip-geometry.test.ts", title: "C9y: a page's real size" },
		{
			test: "src/reader/pages/__tests__/page-strip.test.tsx",
			title: "C9y: keeps the place at the top",
		},
		{
			test: "src/reader/pages/__tests__/page-strip.test.tsx",
			title: "C9y: keeps the place when the strip gets shorter",
		},
		{
			test: "src/reader/pages/__tests__/page-strip.test.tsx",
			title: "C9y: requests only the pages near the screen",
		},
		{
			test: "src/reader/pages/__tests__/page-strip.test.tsx",
			title: "C9y: a jump far into the comic requests the pages there",
		},
	],
	C9z: [
		{ test: STRIP_VIEW, title: "C9z: Single, Scroll and Single again" },
		{
			test: "src/reader/__tests__/reader-pages.test.tsx",
			title: "C9z: Scroll shows the strip",
		},
	],
	C10a: [{ test: STRIP_VIEW, title: "C10a: on e-ink a step moves a screen" }],
	C10b: [
		{
			test: "src/services/db/__tests__/page-books.test.ts",
			title: "C10b: the reader's change stamps",
		},
		{ test: PAGE_BOOK_SYNC, title: "keeps a direction change made here" },
	],
	C10c: [
		{
			test: "src/services/db/__tests__/page-books.test.ts",
			title: "C10c: the file's hint is kept once",
		},
		{
			test: "src/services/db/__tests__/page-books.test.ts",
			title: "C10c: the reader's own pick outranks",
		},
		{
			test: "src/reader/__tests__/reader-pages.test.tsx",
			title: "C10c: a manga opens right to left",
		},
		{
			test: "src/reader/__tests__/reader-pages.test.tsx",
			title: "C10c: a direction chosen for the book",
		},
	],
	C10d: [
		{ test: "src/reader/__tests__/page-view-position.test.ts", title: "C10d: a turn saves" },
		{ test: "src/reader/__tests__/page-view-position.test.ts", title: "C10d: forward from a jump" },
		{
			test: "src/reader/pages/__tests__/spread-plan.test.ts",
			title: "turning onto the last spread",
		},
	],
	C10e: [
		{ test: "src/reader/__tests__/page-view-position.test.ts", title: "C10e: turning double page" },
		{
			test: "src/reader/__tests__/reader-pages.test.tsx",
			title: "C10e: Double pairs the page",
		},
	],
	C10f: [
		{ test: STRIP_VIEW, title: "C10f: a sideways pan of a zoomed strip" },
		{ test: STRIP_VIEW, title: "C10f: a pinch in and back out to fit" },
		{ test: STRIP_VIEW, title: "C10f: Ctrl + wheel zooms and arms no wheel input" },
		{ spec: "e2e/position/strip-zoom.spec.ts", title: "C10f: a pinch in, a pan and a pinch out" },
		{
			test: "src/reader/pages/__tests__/page-strip.test.tsx",
			title: "C10f: a second finger put down after a one-finger scroll began",
		},
	],
	C10g: [
		{ test: STRIP_VIEW, title: "C10g: zoomed, a vertical scroll" },
		{
			test: STRIP_VIEW,
			title: "C10g: a place kept while zoomed comes back to the same spot at fit",
		},
	],
};
