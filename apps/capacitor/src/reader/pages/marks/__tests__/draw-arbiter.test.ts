import { describe, expect, it, vi } from "vitest";
import { type DrawPress, drawArbiter, PALM_PX, PINCH_GRACE_MS } from "../draw-arbiter";

function arbiterWithSink(isOnPage = true) {
	const sink = {
		begin: vi.fn(() => isOnPage),
		extend: vi.fn(),
		end: vi.fn(),
		cancel: vi.fn(),
	};
	return { sink, arbiter: drawArbiter(sink) };
}

const press = (id: number, type: string, time = 0, more: Partial<DrawPress> = {}): DrawPress => ({
	id,
	type,
	button: 0,
	width: 10,
	height: 10,
	time,
	x: 100,
	y: 100,
	...more,
});

describe("who draws while drawing", () => {
	it("draws with one finger and ends the stroke on its release", () => {
		const { sink, arbiter } = arbiterWithSink();
		expect(arbiter.down(press(1, "touch"))).toBe("draw");
		expect(arbiter.move(press(1, "touch", 10))).toBe(true);
		expect(arbiter.up(press(1, "touch", 20))).toBe(true);
		expect(sink.extend).toHaveBeenCalledTimes(1);
		expect(sink.end).toHaveBeenCalledTimes(1);
	});

	it("drops the stroke and pinches when a second finger comes soon", () => {
		const { sink, arbiter } = arbiterWithSink();
		arbiter.down(press(1, "touch", 0));
		arbiter.move(press(1, "touch", 30, { x: 120, y: 130 }));
		expect(arbiter.down(press(2, "touch", PINCH_GRACE_MS - 1))).toEqual({
			pinchWith: { id: 1, x: 120, y: 130 },
		});
		expect(sink.cancel).toHaveBeenCalledTimes(1);
		expect(arbiter.move(press(1, "touch", 200)), "the first finger now pinches").toBe(false);
		expect(arbiter.up(press(1, "touch", 300))).toBe(false);
		expect(sink.end).not.toHaveBeenCalled();
	});

	it("ignores a second finger that comes after the stroke is under way", () => {
		const { sink, arbiter } = arbiterWithSink();
		arbiter.down(press(1, "touch", 0));
		expect(arbiter.down(press(2, "touch", PINCH_GRACE_MS + 1))).toBe("ignore");
		expect(sink.cancel).not.toHaveBeenCalled();
		expect(arbiter.up(press(1, "touch", 400))).toBe(true);
	});

	it("ignores a resting hand", () => {
		const { sink, arbiter } = arbiterWithSink();
		expect(arbiter.down(press(1, "touch", 0, { width: PALM_PX + 1 }))).toBe("ignore");
		expect(arbiter.down(press(2, "touch", 0, { height: PALM_PX + 1 }))).toBe("ignore");
		expect(sink.begin).not.toHaveBeenCalled();
	});

	it("lets only the stylus draw once one is seen; a finger then moves the view", () => {
		const { sink, arbiter } = arbiterWithSink();
		expect(arbiter.down(press(1, "pen"))).toBe("draw");
		expect(arbiter.down(press(2, "touch", 5)), "a hand resting while the stylus draws").toBe(
			"ignore",
		);
		arbiter.up(press(1, "pen", 50));
		expect(arbiter.down(press(3, "touch", 100))).toBe("view");
		expect(sink.begin).toHaveBeenCalledTimes(1);
	});

	it("gives the stylus the stroke a finger had begun", () => {
		const { sink, arbiter } = arbiterWithSink();
		arbiter.down(press(1, "touch"));
		expect(arbiter.down(press(2, "pen", 500))).toBe("draw");
		expect(sink.cancel).toHaveBeenCalledTimes(1);
		expect(arbiter.move(press(1, "touch", 510))).toBe(false);
	});

	it("draws with the mouse's main button and pans with the middle one or with Space held", () => {
		const { arbiter } = arbiterWithSink();
		expect(arbiter.down(press(1, "mouse", 0, { button: 1 }))).toBe("view");
		arbiter.up(press(1, "mouse", 10, { button: 1 }));
		expect(arbiter.down(press(1, "mouse", 20, { button: 2 }))).toBe("ignore");
		arbiter.setSpaceHeld(true);
		expect(arbiter.down(press(1, "mouse", 30))).toBe("view");
		arbiter.up(press(1, "mouse", 40));
		arbiter.setSpaceHeld(false);
		expect(arbiter.down(press(1, "mouse", 50))).toBe("draw");
	});

	it("moves the view with a finger pressed off every page", () => {
		const { arbiter } = arbiterWithSink(false);
		expect(arbiter.down(press(1, "touch"))).toBe("view");
		expect(arbiter.down(press(2, "mouse"))).toBe("ignore");
	});
});
