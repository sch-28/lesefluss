// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PositionCause } from "../../../services/telemetry/position-counts";
import { createPositionController, type PositionView } from "../controller";
import { fakeTimers, fakeView, settleLeftovers, testWriter } from "./fakes";

const heard = vi.hoisted(() => [] as string[]);
vi.mock("../../../services/telemetry/position-counts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	countPosition: (cause: string) => heard.push(cause),
}));

beforeEach(() => {
	heard.length = 0;
});
afterEach(settleLeftovers);

type Options = { view?: ReturnType<typeof fakeView>; clock?: { t: number } };

const setup = ({ view = fakeView(), clock }: Options = {}) => {
	const timers = fakeTimers();
	const { writer, writes } = testWriter({ persistedWord: 100 });
	const controller = createPositionController({
		word: 100,
		wordCount: 1000,
		writer,
		schedule: timers.schedule,
		now: clock ? () => clock.t : undefined,
	});
	const listener = vi.fn();
	controller.subscribe(listener);
	controller.attach(view.view);
	return { controller, writes, timers, listener, ...view };
};
type Setup = ReturnType<typeof setup>;

const run = (act: (c: Setup) => void, options?: Options) => {
	const c = setup(options);
	act(c);
	c.timers.fireNext();
	return { words: c.writes.words(), word: c.controller.word() };
};

const foreign = (c: Setup, top: number) => {
	c.controller.rested();
	c.state.scrollTop = top;
	c.controller.scroll();
	c.controller.scrollEnd(top);
};

const endOfBook = (maxTop: { value: number }) => {
	const base = fakeView();
	const view: PositionView = {
		...base.view,
		seek(kept) {
			const target = Math.min(maxTop.value, kept.word * base.state.lineHeight - kept.offsetPx);
			if (target === base.state.scrollTop) return null;
			base.state.scrollTop = target;
			return target;
		},
		atEnd: () => base.state.scrollTop >= maxTop.value,
	};
	return { view, state: base.state };
};

const scenarios: [PositionCause, () => ReturnType<typeof run>, number[]][] = [
	[
		"resize",
		() =>
			run((c) => {
				c.state.height = 500;
				foreign(c, 6000);
			}),
		[],
	],
	[
		"relayout",
		() => {
			const clock = { t: 0 };
			return run(
				(c) => {
					c.controller.rested();
					c.controller.relayout();
					clock.t += 100;
					foreign(c, 6000);
				},
				{ clock },
			);
		},
		[],
	],
	["nearForeign", () => run((c) => foreign(c, 2000 + 380)), []],
	["foreignFar", () => run((c) => foreign(c, 2000 + 400)), [120]],
	[
		"voice",
		() =>
			run((c) => {
				c.controller.voice(vi.fn()).spoken(150);
				foreign(c, 6000);
			}),
		[150],
	],
	[
		"endOfBook",
		() => {
			const maxTop = { value: 1700 };
			return run(
				(c) => {
					c.controller.rested();
					c.controller.wheel();
					maxTop.value = 1600;
					c.state.scrollTop = 1600;
					c.controller.scroll();
					c.controller.scrollEnd(1600);
				},
				{ view: endOfBook(maxTop) },
			);
		},
		[],
	],
];

describe("the position rule's counters (LESE-315)", () => {
	it.each(
		scenarios,
	)("ac-1: counts %s once where the rule steps in, and saves as before", (cause, scenario, saved) => {
		const { words } = scenario();
		expect(heard).toEqual([cause]);
		expect(words).toEqual(saved);
	});

	it("counts nothing for the reader's own scroll", () => {
		const c = setup();
		c.controller.rested();
		c.controller.wheel();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.scrollEnd(2400);
		c.timers.fireNext();
		expect(c.writes.words()).toEqual([120]);
		expect(heard).toEqual([]);
	});
});
