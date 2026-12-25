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
		isCapped: false,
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

	it("names no hit when the place lies past every loaded hit of a capped list (LESE-414)", () => {
		const back = hitAtWord({ ...hits, isCapped: true }, 95);
		expect(back).toMatchObject({ index: 2, isPast: true });
		expect(stepHit(back, -1)).toMatchObject({ index: 2, isPast: false });
		expect(stepHit(back, 1)).toMatchObject({ index: 0, isPast: false });
		expect(hitAtWord({ ...hits, isCapped: true }, 30).isPast).toBeFalsy();
		expect(hitAtWord(hits, 95).isPast).toBe(false);
	});

	it("makes current the hit at or after the word, else the last", () => {
		expect(hitAtWord(hits, 0).index).toBe(0);
		expect(hitAtWord(hits, 51).index).toBe(1);
		expect(hitAtWord(hits, 52).index).toBe(2);
		expect(hitAtWord(hits, 95).index).toBe(2);
	});
});
