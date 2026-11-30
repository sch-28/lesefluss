// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BrowseController, type BrowseSession } from "../../pages/reader/browse-controller";
import { POLL_MS, SessionTracker } from "../../pages/reader/session-tracker";
import type { SaveSource } from "../../test-hooks/reader";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { feedSession } from "../shell/session-feed";

type Row = Record<string, unknown>;

const START = 1_000;
const WORDS = 100_000;

/** One clock, one tracker per arm; ids and times come out the same when the arms agree. */
function trackerArm(clock: { t: number }, getPosition: () => number) {
	const rows: Row[] = [];
	let ids = 0;
	const tracker = new SessionTracker({
		bookId: "b1",
		mode: "scroll",
		getPosition,
		getWpmSetting: () => null,
		persist: (row, kind) => rows.push({ kind, ...row }),
		remove: (id) => rows.push({ kind: "removed", id }),
		minDurationMs: 0,
		now: () => clock.t,
		newId: () => `s${++ids}`,
	});
	tracker.setForeground(true);
	tracker.setReading(true);
	const session: BrowseSession = {
		end: () => tracker.finalize(),
		discard: () => tracker.discard(),
		rewind: (word) => tracker.rewindTo(word),
		backfill: (span) => tracker.backfill(span),
	};
	return { tracker, rows, session };
}

/** A BrowseController fed from settles, saving each settle outside browse. */
function browseArm(clock: { t: number }) {
	const state = { last: START, persisted: START };
	const saves: number[] = [];
	let undo: (() => void) | null = null;
	const write = (word: number) => {
		saves.push(word);
		state.persisted = word;
	};
	let browse: BrowseController | undefined;
	const arm = trackerArm(clock, () => browse?.anchor ?? state.last);
	browse = new BrowseController({
		getLastWord: () => state.last,
		getPersistedWord: () => state.persisted,
		isRsvp: () => false,
		writePosition: write,
		showUnsavedMove: (word) => {
			state.last = word;
		},
		getSession: () => arm.session,
		onAnchorChange: (anchor) => arm.tracker.setReading(anchor === null),
		notifyAutoCommit: (_word, u) => {
			undo = u;
		},
		now: () => clock.t,
	});
	return {
		...arm,
		saves,
		settle(to: number) {
			const resumed = browse.recordSettle(state.last, to);
			state.last = to;
			arm.tracker.markActivity();
			if (resumed) browse.autoCommit();
			else if (!browse.isBrowsing && to !== state.persisted) write(to);
		},
		jump(to: number) {
			browse.enterForJump(to);
			state.last = to;
		},
		back: () => browse.back(),
		readFromHere: () => browse.readFromHere(),
		undo: () => undo?.(),
	};
}

/** The new reader: the controller's events feed the same tracker. */
function controllerArm(clock: { t: number }) {
	const saves: number[] = [];
	const writer: SaveWriter = {
		save: (word: number, _source: SaveSource) => void saves.push(word),
		flush: async () => true,
		adopt() {},
		skipped() {},
		lowered: () => false,
		dispose: async () => {},
	};
	const controller = createPositionController({
		word: START,
		wordCount: WORDS,
		writer,
		now: () => clock.t,
	});
	let target = START;
	controller.attach({
		sample: () => ({ word: target, offsetPx: 0 }),
		offsetOf: () => 0,
		height: () => 800,
		seek: (kept) => {
			target = kept.word;
			return null;
		},
	});
	const arm = trackerArm(clock, () => controller.word());
	let undo: (() => void) | null = null;
	feedSession(
		controller,
		{
			...arm.session,
			markActivity: () => arm.tracker.markActivity(),
			setReading: (r) => arm.tracker.setReading(r),
		},
		(_word, u) => {
			undo = u;
		},
	);
	return {
		...arm,
		saves,
		settle(to: number) {
			target = to;
			controller.turn();
		},
		jump: (to: number) => controller.jump(to),
		back: () => controller.back(),
		readFromHere: () => controller.readFromHere(),
		undo: () => undo?.(),
	};
}

type Arm = ReturnType<typeof browseArm> | ReturnType<typeof controllerArm>;
type Step = { wait: number; act: (arm: Arm) => void };

function drive(steps: readonly Step[]) {
	const run = (make: (clock: { t: number }) => Arm) => {
		const clock = { t: 1_700_000_000_000 };
		const arm = make(clock);
		for (const { wait, act } of steps) {
			for (let waited = 0; waited < wait; waited += POLL_MS) {
				clock.t += Math.min(POLL_MS, wait - waited);
				arm.tracker.tick();
			}
			act(arm);
		}
		clock.t += POLL_MS;
		arm.tracker.tick();
		arm.tracker.finalize();
		return { rows: arm.rows, saves: arm.saves };
	};
	return { browse: run(browseArm), controller: run(controllerArm) };
}

const read = (from: number, pages: number, wordsPerPage = 120, wait = 30_000): Step[] =>
	Array.from({ length: pages }, (_, i) => ({
		wait,
		act: (a: Arm) => a.settle(from + (i + 1) * wordsPerPage),
	}));

const skimTo = (to: number): Step => ({ wait: 500, act: (a) => a.settle(to) });

describe("session tracker fed by the controller", () => {
	it("records the same sittings and read spans as the BrowseController across a skim, resumed reading and its undo", () => {
		const { browse, controller } = drive([
			...read(START, 4),
			skimTo(40_000),
			...read(40_000, 6),
			{ wait: 1_000, act: (a) => a.undo() },
			...read(START + 480, 3),
		]);
		expect(controller.rows).toEqual(browse.rows);
		expect(browse.rows.map((r) => r.kind)).toContain("removed");
		expect(controller.saves).toEqual(browse.saves);
	});

	it("records the same sittings for a search jump, then Read from here", () => {
		const { browse, controller } = drive([
			...read(START, 3),
			{ wait: 2_000, act: (a) => a.jump(60_000) },
			{ wait: 4_000, act: (a) => a.readFromHere() },
			...read(60_000, 3),
		]);
		expect(controller.rows).toEqual(browse.rows);
	});

	it("records the same sittings for a skim and Back", () => {
		const { browse, controller } = drive([
			...read(START, 3),
			skimTo(30_000),
			{ wait: 3_000, act: (a) => a.back() },
			...read(START + 360, 3),
		]);
		expect(controller.rows).toEqual(browse.rows);
	});
});

describe("browse leaves the saved position alone (ac-2)", () => {
	it("a jump saves nothing until the reader reads there", () => {
		const { browse, controller } = drive([
			...read(START, 2),
			{ wait: 2_000, act: (a) => a.jump(60_000) },
			{ wait: 1_000, act: (a) => a.settle(60_050) },
		]);
		expect(controller.saves).toEqual([START + 120, START + 240]);
		expect(controller.saves).toEqual(browse.saves);

		const resumed = drive([
			...read(START, 2),
			{ wait: 2_000, act: (a) => a.jump(60_000) },
			...read(60_000, 6),
		]);
		expect(resumed.controller.saves.at(-1)).toBeGreaterThan(60_000);
		expect(resumed.controller.saves).toEqual(resumed.browse.saves);
	});
});

describe("a fling to the end, then close (LESE-327 ac-9)", () => {
	it("leaves the sitting's words, speed, end spot and the saved place where reading stopped", () => {
		const near = WORDS - 6_000;
		const stopped = near + 4 * 120;
		const { browse, controller } = drive([
			...read(START, 1),
			{ wait: 1_000, act: (a) => a.jump(near) },
			{ wait: 1_000, act: (a) => a.readFromHere() },
			...read(near, 4),
			skimTo(WORDS - 50),
		]);
		const last = controller.rows.at(-1);
		expect(last).toMatchObject({
			kind: "flush",
			wordsRead: 480,
			endWord: stopped,
			furthestWord: stopped,
		});
		expect(last?.wpmAvg).toBeGreaterThan(200);
		expect(last?.wpmAvg).toBeLessThan(260);
		expect(controller.saves.at(-1)).toBe(stopped);
		expect(controller.rows).toEqual(browse.rows);
		expect(controller.saves).toEqual(browse.saves);
	});
});
