import type {
	PositionWrite,
	PositionWriteInput,
	PositionWriteOutcome,
} from "../../../pages/reader/position-write";
import type { KeptWord, PositionView } from "../controller";
import { createSaveWriter, type SaveWriterOptions } from "../save-writer";

type PendingWrite = {
	input: PositionWriteInput;
	stamp: number;
	settle(o: PositionWriteOutcome): void;
};

const unsettled = new Set<PendingWrite>();

/** Lands what a test left in flight, so its writer stops holding up the shared flush. */
export async function settleLeftovers() {
	while (unsettled.size > 0) {
		for (const call of unsettled) call.settle({ kind: "written" });
		await tick();
	}
}

/** A write whose outcome the test settles by hand. */
export function fakeWrites() {
	const calls: PendingWrite[] = [];
	const write = (input: PositionWriteInput): PositionWrite => {
		const stamp = Math.max(input.readStamp ?? input.baseRev + 1, input.baseRev + 1);
		let resolve!: (o: PositionWriteOutcome) => void;
		const outcome = new Promise<PositionWriteOutcome>((r) => {
			resolve = r;
		});
		const call: PendingWrite = {
			input,
			stamp,
			settle(o) {
				unsettled.delete(call);
				resolve(o);
			},
		};
		unsettled.add(call);
		calls.push(call);
		return { stamp, outcome };
	};
	return { calls, write, words: () => calls.map((c) => c.input.word) };
}

export function fakeClock(start = 10_000) {
	let t = start;
	return { now: () => t, advance: (ms: number) => (t += ms) };
}

/** Timers the test fires by hand, in the order they were scheduled. */
export function fakeTimers() {
	const pending: { run: () => void; ms: number }[] = [];
	const schedule = (run: () => void, ms: number) => {
		const timer = { run, ms };
		pending.push(timer);
		return () => {
			const i = pending.indexOf(timer);
			if (i >= 0) pending.splice(i, 1);
		};
	};
	const fireNext = () => {
		const timer = pending.shift();
		timer?.run();
		return timer?.ms;
	};
	return { schedule, fireNext, delays: () => pending.map((t) => t.ms) };
}

export function testWriter(overrides: Partial<SaveWriterOptions> = {}) {
	const writes = fakeWrites();
	const clock = fakeClock();
	const timers = fakeTimers();
	const handedOff: number[] = [];
	const keptQueued: number[] = [];
	const writer = createSaveWriter({
		bookId: "b1",
		seriesId: null,
		contentRev: 3,
		baseRev: 1000,
		persistedWord: 100,
		write: writes.write,
		stampAt: (readAt, baseRev) => Math.max(readAt, baseRev + 1),
		now: clock.now,
		schedule: timers.schedule,
		handOff: (save) => handedOff.push(save.word),
		keepQueued: (save) => keptQueued.push(save.word),
		...overrides,
	});
	return { writer, writes, clock, timers, handedOff, keptQueued };
}

/** One word per line; a relayout changes the line height. */
export function fakeView(lineHeight = 20) {
	const state = { lineHeight, scrollTop: 0, seeks: 0, height: 800 };
	const view: PositionView = {
		sample(): KeptWord {
			const word = Math.ceil(state.scrollTop / state.lineHeight);
			return { word, offsetPx: word * state.lineHeight - state.scrollTop };
		},
		offsetOf: (word) => word * state.lineHeight - state.scrollTop,
		height: () => state.height,
		seek(kept) {
			const target = kept.word * state.lineHeight - kept.offsetPx;
			if (target === state.scrollTop) return null;
			state.scrollTop = target;
			state.seeks++;
			return target;
		},
	};
	return { view, state };
}

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
