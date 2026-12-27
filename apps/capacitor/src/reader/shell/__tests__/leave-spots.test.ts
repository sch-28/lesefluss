import { describe, expect, it } from "vitest";
import { hitAtWord, stepHit } from "../hit-steps";
import { leaveSpots } from "../leave-spots";
import type { SearchHits } from "../search-hits";

describe("leaveSpots (LESE-414.1)", () => {
	it("asks nothing when the browse ended on the saved word", () => {
		expect(leaveSpots(500, 500, 1000)).toBeNull();
	});

	it("names two percents, with a tenth where whole percents agree", () => {
		expect(leaveSpots(800, 100, 1000)).toEqual({ browsed: "80%", saved: "10%" });
		expect(leaveSpots(10_090, 10_010, 100_000)).toEqual({ browsed: "10.1%", saved: "10%" });
		expect(leaveSpots(10_040, 10_010, 100_000)).toBeNull();
	});

	it("asks nothing when the pages are the same page", () => {
		const page = (word: number) => `Page ${Math.floor(word / 2000) + 1} of 3`;
		expect(leaveSpots(1500, 10, 6000, page)).toBeNull();
		expect(leaveSpots(4500, 10, 6000, page)).toEqual({
			browsed: "Page 3 of 3",
			saved: "Page 1 of 3",
		});
	});
});

describe("hitAtWord (LESE-414.3)", () => {
	const hits: SearchHits = {
		spans: [
			{ start: 10, end: 11 },
			{ start: 50, end: 52 },
			{ start: 90, end: 91 },
		],
		marks: [],
		index: 0,
	};

	it("lets Next show a hit ahead of the place first, then step on; Previous goes back from it", () => {
		const back = hitAtWord(hits, 30);
		expect(back).toMatchObject({ index: 1, isAhead: true });
		expect(stepHit(back, 1).index).toBe(1);
		expect(stepHit(stepHit(back, 1), 1).index).toBe(2);
		expect(stepHit(back, -1).index).toBe(0);
		expect(hitAtWord(hits, 51)).toMatchObject({ index: 1, isAhead: false });
		expect(stepHit(hitAtWord(hits, 51), 1).index).toBe(2);
	});

	const all = () => ({
		...hits,
		spans: [...hits.spans, { start: 130, end: 131 }, { start: 170, end: 171 }],
	});

	it("finds the rest of a stopped search when a step or the place passes its last hit (LESE-432.10)", () => {
		const stopped: SearchHits = { ...hits, all };
		const on = stepHit({ ...stopped, index: 2 }, 1);
		expect(on.index).toBe(3);
		expect(on.spans).toHaveLength(5);
		expect(stepHit({ ...stopped, index: 0 }, -1).index).toBe(4);
		expect(stepHit({ ...stopped, index: 1 }, 1)).toMatchObject({ index: 2, all });
		expect(hitAtWord(stopped, 95)).toMatchObject({ index: 3, isAhead: true });
		expect(hitAtWord(stopped, 200)).toMatchObject({ index: 4, isAhead: false });
	});

	it("makes current the hit at or after the word, else the last", () => {
		expect(hitAtWord(hits, 0).index).toBe(0);
		expect(hitAtWord(hits, 51).index).toBe(1);
		expect(hitAtWord(hits, 52).index).toBe(2);
		expect(hitAtWord(hits, 95).index).toBe(2);
	});
});
