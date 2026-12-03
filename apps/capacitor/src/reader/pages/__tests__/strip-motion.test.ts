import { afterEach, describe, expect, it, vi } from "vitest";
import { createStripMotion, STILL_MS } from "../strip-motion";

describe("createStripMotion", () => {
	afterEach(() => vi.useRealTimers());

	it("takes its first read as where it starts, not as a move", () => {
		const motion = createStripMotion(() => {});
		expect(motion.read(4000, 0)).toEqual({ heading: 1, isMoving: false });
		motion.stop();
	});

	it("moves while the offset changed within STILL_MS, the way it last changed", () => {
		const motion = createStripMotion(() => {});
		expect(motion.read(0, 1000)).toEqual({ heading: 1, isMoving: false });
		expect(motion.read(300, 1010)).toEqual({ heading: 1, isMoving: true });
		expect(motion.read(300, 1010 + STILL_MS - 1)).toEqual({ heading: 1, isMoving: true });
		expect(motion.read(200, 1200)).toEqual({ heading: -1, isMoving: true });
		expect(motion.read(200, 1200 + STILL_MS)).toEqual({ heading: -1, isMoving: false });
		motion.stop();
	});

	it("calls onStill once the strip stops, and not after stop", () => {
		vi.useFakeTimers();
		const onStill = vi.fn();
		const motion = createStripMotion(onStill);
		motion.read(0, 0);
		motion.read(100, 10);
		vi.advanceTimersByTime(STILL_MS + 1);
		expect(onStill).toHaveBeenCalledTimes(1);
		motion.read(200, 1000);
		motion.stop();
		vi.advanceTimersByTime(STILL_MS + 1);
		expect(onStill).toHaveBeenCalledTimes(1);
	});
});
