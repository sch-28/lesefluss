import { describe, expect, it } from "vitest";
import { clampDrag, createVelocity, dragLayers, releaseTurns } from "../drag-turn";

const W = 300;

describe("dragLayers", () => {
	it("slide moves both pages with the finger, the incoming one a page beside", () => {
		expect(dragLayers("slide", true, -100, W, -1)).toEqual({
			leaving: -100,
			coming: 200,
			isLeavingOnTop: true,
		});
		expect(dragLayers("slide", false, 100, W, 1)).toEqual({
			leaving: 100,
			coming: -200,
			isLeavingOnTop: true,
		});
	});

	it("page forward lifts the page off the next one, which stays still", () => {
		expect(dragLayers("page", true, -100, W, -1)).toEqual({
			leaving: -100,
			coming: 0,
			isLeavingOnTop: true,
		});
	});

	it("page back lays the incoming page over the one being left", () => {
		expect(dragLayers("page", false, 100, W, 1)).toEqual({
			leaving: 0,
			coming: -200,
			isLeavingOnTop: false,
		});
	});

	it("mirrors for right to left: forward is a finger moving right", () => {
		expect(dragLayers("page", true, 100, W, 1)).toEqual({
			leaving: 100,
			coming: 0,
			isLeavingOnTop: true,
		});
		expect(dragLayers("page", false, -100, W, -1)).toEqual({
			leaving: 0,
			coming: 200,
			isLeavingOnTop: false,
		});
	});
});

describe("clampDrag", () => {
	it("holds the drag to the way it started and to one page", () => {
		expect(clampDrag(40, -1, W)).toBe(0);
		expect(clampDrag(-400, -1, W)).toBe(-W);
		expect(clampDrag(-40, 1, W)).toBe(0);
		expect(clampDrag(120, 1, W)).toBe(120);
	});
});

describe("releaseTurns", () => {
	it("turns past a third of the page", () => {
		expect(releaseTurns(-W / 3, 0, W)).toBe(true);
		expect(releaseTurns(-W / 3 + 1, 0, W)).toBe(false);
	});

	it("turns on a flick the way the drag goes, not a slow or back-moving release", () => {
		expect(releaseTurns(-30, -0.8, W)).toBe(true);
		expect(releaseTurns(-30, -0.2, W)).toBe(false);
		expect(releaseTurns(-80, 0.8, W)).toBe(false);
		expect(releaseTurns(-10, -2, W)).toBe(false);
	});
});

describe("createVelocity", () => {
	it("is the speed over the last move", () => {
		const velocity = createVelocity();
		velocity.add(100, 0);
		velocity.add(90, 10);
		velocity.add(50, 20);
		expect(velocity.get(25)).toBe(-4);
		expect(velocity.get(200), "a finger that rested before it lifted flicked nothing").toBe(0);
	});
});
