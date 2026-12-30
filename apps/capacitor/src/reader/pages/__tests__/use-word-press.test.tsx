import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { type Rendered, render } from "@/test/render";
import type { PageSelectInput } from "../page-selection";
import type { Point } from "../page-zoom";
import { useWordPress } from "../use-word-press";
import type { WordPress } from "../word-press";
import { withWordPress } from "../word-press-pointers";

function words(isOnWord = true) {
	let isOpen = false;
	return {
		isOpen: vi.fn(() => isOpen),
		isOnWord: vi.fn(() => isOnWord),
		begin: vi.fn(() => {
			isOpen = isOnWord;
			return isOnWord;
		}),
		extend: vi.fn(),
		settle: vi.fn(),
		close: vi.fn(() => {
			isOpen = false;
		}),
	} satisfies PageSelectInput;
}

let view: Rendered | undefined;
let press: WordPress;
async function mount(select: PageSelectInput | null, onHold?: (at: Point) => boolean) {
	function Probe() {
		press = useWordPress(select, onHold);
		return null;
	}
	view = await render(<Probe />);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
});

describe("a press on a page's words", () => {
	it("a finger held still selects the word, and its drag extends the selection", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "touch");
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(select.begin).toHaveBeenCalledWith({ x: 10, y: 10 });
		expect(press.move({ x: 80, y: 10 })).toBe(true);
		expect(select.extend).toHaveBeenCalledWith({ x: 80, y: 10 });
		expect(select.settle).not.toHaveBeenCalled();
		expect(press.up({ x: 80, y: 10 }, 0)).toBe(true);
		expect(select.settle).toHaveBeenCalledOnce();
	});

	it("a selecting press cancelled (a second finger) still lets the selection settle", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "touch");
		vi.advanceTimersByTime(LONG_PRESS_MS);
		press.cancel();
		expect(select.settle).toHaveBeenCalledOnce();
	});

	it("a finger that moves past the slop before the hold selects nothing", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "touch");
		expect(press.move({ x: 60, y: 10 })).toBe(false);
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(select.begin).not.toHaveBeenCalled();
		expect(press.up({ x: 60, y: 10 }, 0)).toBe(false);
	});

	it("a cancelled press (a pinch) selects nothing", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "touch");
		press.cancel();
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(select.begin).not.toHaveBeenCalled();
	});

	it("a mouse drag from a word selects; from beside the words it is left to the page", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.isOnWord()).toBe(true);
		expect(press.move({ x: 12, y: 10 })).toBe(true);
		expect(press.move({ x: 80, y: 10 })).toBe(true);
		expect(select.begin).toHaveBeenCalledWith({ x: 10, y: 10 });
		expect(select.extend).toHaveBeenCalledWith({ x: 80, y: 10 });
		view?.unmount();

		const blank = words(false);
		await mount(blank);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.move({ x: 80, y: 10 })).toBe(false);
		expect(blank.begin).not.toHaveBeenCalled();
	});

	it("a tap while a selection is open closes it and is not the page's", async () => {
		const select = words();
		await mount(select);
		select.begin();
		press.down({ x: 200, y: 200 }, "touch");
		expect(press.up({ x: 201, y: 200 }, 0)).toBe(true);
		expect(select.close).toHaveBeenCalled();
	});

	it("a mouse's double click on a word selects it, as in text, and the page never sees the second click (LESE-413.8 ac-3)", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.up({ x: 10, y: 10 }, 1000), "the first click is the page's").toBe(false);
		press.down({ x: 11, y: 10 }, "mouse");
		expect(press.up({ x: 11, y: 10 }, 1200)).toBe(true);
		expect(select.begin).toHaveBeenCalledWith({ x: 11, y: 10 });
		expect(select.settle).toHaveBeenCalledOnce();
	});

	it("two clicks too slow, too far apart or beside the words select nothing", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "mouse");
		press.up({ x: 10, y: 10 }, 1000);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.up({ x: 10, y: 10 }, 1400), "past the double click's time").toBe(false);
		press.down({ x: 200, y: 10 }, "mouse");
		expect(press.up({ x: 200, y: 10 }, 1500), "out of its reach").toBe(false);
		expect(select.begin).not.toHaveBeenCalled();
		view?.unmount();

		const blank = words(false);
		await mount(blank);
		press.down({ x: 10, y: 10 }, "mouse");
		press.up({ x: 10, y: 10 }, 1000);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.up({ x: 10, y: 10 }, 1100), "beside the words: the page's double click").toBe(
			false,
		);
		expect(blank.begin).not.toHaveBeenCalled();
	});

	it("two quick finger taps on a word are no double click: the page keeps its double tap", async () => {
		const select = words();
		await mount(select);
		press.down({ x: 10, y: 10 }, "touch");
		press.up({ x: 10, y: 10 }, 1000);
		press.down({ x: 10, y: 10 }, "touch");
		expect(press.up({ x: 10, y: 10 }, 1100)).toBe(false);
		expect(select.begin).not.toHaveBeenCalled();
	});

	it("with no page text every press is the page's", async () => {
		await mount(null);
		press.down({ x: 10, y: 10 }, "mouse");
		expect(press.move({ x: 80, y: 10 })).toBe(false);
		expect(press.up({ x: 80, y: 10 }, 0)).toBe(false);
		expect(press.isOpen()).toBe(false);
	});

	it("in the strip, a second finger (a pinch) drops the first finger's hold", async () => {
		const select = words();
		await mount(select);
		const handlers = {
			onPointerDown: vi.fn(),
			onPointerMove: vi.fn(),
			onPointerUp: vi.fn(),
			onPointerCancel: vi.fn(),
		};
		const strip = withWordPress(handlers, press);
		const finger = (isPrimary: boolean) =>
			({
				isPrimary,
				button: 0,
				pointerType: "touch",
				clientX: 10,
				clientY: 10,
				target: document.body,
			}) as never;
		strip.onPointerDown(finger(true));
		strip.onPointerDown(finger(false));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(select.begin).not.toHaveBeenCalled();
		expect(handlers.onPointerDown).toHaveBeenCalledTimes(2);
	});
});

describe("a finger held off every word (LESE-433)", () => {
	const at = { x: 10, y: 10 };
	const hold = () => vi.advanceTimersByTime(LONG_PRESS_MS);

	it.each([
		["a page without words", null],
		["the empty part of a page with words", words(false)],
	])("opens the menu on %s, and its later moves and release are no pan or tap", async (_, select) => {
		const onHold = vi.fn(() => true);
		await mount(select, onHold);
		press.down(at, "touch");
		vi.advanceTimersByTime(LONG_PRESS_MS - 1);
		expect(onHold).not.toHaveBeenCalled();
		hold();
		expect(onHold.mock.calls).toEqual([[at]]);
		expect(press.move({ x: 90, y: 10 })).toBe(true);
		expect(press.up({ x: 90, y: 10 }, 0)).toBe(true);
		press.down(at, "touch");
		expect(press.up(at, 100), "the next quick press is a tap again").toBe(false);
	});

	it("selects a word under it instead", async () => {
		const onHold = vi.fn(() => true);
		await mount(words(), onHold);
		press.down(at, "touch");
		hold();
		expect(onHold).not.toHaveBeenCalled();
		expect(press.isOpen()).toBe(true);
	});

	it("opens nothing while a selection is open: the release closes that, as before", async () => {
		const onHold = vi.fn(() => true);
		const select = words();
		await mount(select, onHold);
		press.down(at, "touch");
		hold();
		press.up(at, 0);
		select.begin.mockReturnValue(false);
		press.down({ x: 200, y: 200 }, "touch");
		hold();
		expect(press.up({ x: 200, y: 200 }, 900)).toBe(true);
		expect(onHold).not.toHaveBeenCalled();
		expect(select.close).toHaveBeenCalledOnce();
	});

	it("opens nothing past the slop, not even when the finger comes back", async () => {
		const onHold = vi.fn(() => true);
		await mount(null, onHold);
		press.down(at, "touch");
		expect(press.move({ x: 60, y: 10 })).toBe(false);
		expect(press.move(at)).toBe(false);
		hold();
		expect(onHold).not.toHaveBeenCalled();
		expect(press.up(at, 900)).toBe(false);
	});

	it("still opens after a tremble inside the slop", async () => {
		const onHold = vi.fn(() => true);
		await mount(null, onHold);
		press.down(at, "touch");
		press.move({ x: 13, y: 12 });
		hold();
		expect(onHold).toHaveBeenCalledOnce();
	});

	it.each(["cancel", "up"] as const)("opens nothing after %s", async (end) => {
		const onHold = vi.fn(() => true);
		await mount(null, onHold);
		press.down(at, "touch");
		if (end === "cancel") press.cancel();
		else press.up(at, 100);
		hold();
		expect(onHold).not.toHaveBeenCalled();
	});

	it("leaves a hold no menu took (off the page) a press like any other", async () => {
		await mount(null, () => false);
		press.down(at, "touch");
		hold();
		expect(press.move({ x: 60, y: 10 })).toBe(false);
		expect(press.up({ x: 60, y: 10 }, 900)).toBe(false);
	});

	it("is a finger's or a pen's only: a held mouse opens nothing", async () => {
		const onHold = vi.fn(() => true);
		await mount(null, onHold);
		press.down(at, "mouse");
		hold();
		expect(onHold).not.toHaveBeenCalled();
		expect(press.isFingerDown()).toBe(false);
	});

	it("in the strip, a second finger before the time opens nothing", async () => {
		const onHold = vi.fn(() => true);
		await mount(null, onHold);
		const none = () => {};
		const strip = withWordPress(
			{ onPointerDown: none, onPointerMove: none, onPointerUp: none, onPointerCancel: none },
			press,
		);
		const event = (isPrimary: boolean) =>
			({
				isPrimary,
				button: 0,
				clientX: 10,
				clientY: 10,
				pointerType: "touch",
				target: document.body,
				nativeEvent: {},
			}) as never;
		strip.onPointerDown(event(true));
		strip.onPointerDown(event(false));
		hold();
		expect(onHold).not.toHaveBeenCalled();
	});
});
