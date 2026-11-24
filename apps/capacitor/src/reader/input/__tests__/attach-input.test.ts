import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { sectionsEmitter } from "../../layouts/layout";
import { attachInput, EDGE_HOLD_MS, type InputHandlers, SETTLE_MS } from "../attach-input";
import { selectedWords, selectWords } from "../selection";
import { CHAR_PX, mountedLine } from "./input-fixture";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.getSelection()?.removeAllRanges();
});

const touchEvent = (
	type: string,
	touches: { x: number; y: number; id: number }[],
	ended = touches,
) =>
	Object.assign(new Event(type), {
		touches: type === "touchend" ? [] : touches.map(toTouch),
		changedTouches: ended.map(toTouch),
	});
const toTouch = ({ x, y, id }: { x: number; y: number; id: number }) => ({
	identifier: id,
	clientX: x,
	clientY: y,
});
const pointer = (type: string, x: number, init: PointerEventInit = {}) =>
	new PointerEvent(type, { clientX: x, clientY: 10, pointerType: "mouse", bubbles: true, ...init });

function setup(extra: Partial<InputHandlers> = {}) {
	const { section, node } = mountedLine();
	const target = section.el.parentElement as HTMLElement;
	vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 220, 400));
	const handlers = { twoFingerTap: vi.fn(), selection: vi.fn(), wordTap: vi.fn(), ...extra };
	const input = attachInput(
		target,
		{ onSectionsChange: sectionsEmitter(() => [section]).subscribe },
		handlers,
	);
	const select = (from: number, to: number) => {
		const range = document.createRange();
		range.setStart(node, from);
		range.setEnd(node, to);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
	};
	return { section, node, target, handlers, input, select };
}

const at = (char: number) => char * CHAR_PX + 3;

describe("selection words", () => {
	it("snaps a selection to whole canonical words, and one ending at a word's start leaves that word out", () => {
		const { section, select } = setup();
		const selection = document.getSelection() as Selection;
		select(2, 8);
		expect(selectedWords(selection, [section])).toEqual({ start: 0, end: 1 });
		selectWords(selection, [section], { start: 0, end: 1 });
		expect(selection.toString()).toBe("alpha beta");
		select(7, 11);
		expect(selectedWords(selection, [section])).toEqual({ start: 1, end: 1 });
	});
});

describe("book input", () => {
	it("long-press selects the word under the finger and reports it", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(document.getSelection()?.toString()).toBe("beta");
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 1 });
	});

	it("a press that moves is a scroll, not a long-press", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		target.dispatchEvent(touchEvent("touchmove", [{ x: at(7), y: 60, id: 0 }]));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(handlers.selection).not.toHaveBeenCalled();
	});

	it("snaps a drag selection once it rests and clears it on Escape", () => {
		const { target, handlers, select } = setup();
		target.dispatchEvent(pointer("pointerdown", at(2)));
		select(2, 13);
		document.dispatchEvent(new Event("selectionchange"));
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(handlers.selection).not.toHaveBeenCalled();
		document.dispatchEvent(pointer("pointerup", at(13)));
		vi.advanceTimersByTime(SETTLE_MS);
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 0, end: 2 });
		expect(document.getSelection()?.toString()).toBe("alpha beta gamma");
		target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(handlers.selection).toHaveBeenLastCalledWith(null);
		expect(document.getSelection()?.isCollapsed).toBe(true);
	});

	it("reports a word tap only after its own press on the same word", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10 }));
		expect(handlers.wordTap).not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointerdown", at(12)));
		target.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10 }));
		expect(handlers.wordTap).toHaveBeenCalledWith(2);
	});

	it("snaps the selection when the WebView takes the long-press and cancels the touch", () => {
		const { target, handlers, select } = setup();
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		select(6, 9);
		document.dispatchEvent(new Event("selectionchange"));
		target.dispatchEvent(touchEvent("touchcancel", []));
		vi.advanceTimersByTime(SETTLE_MS);
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 1 });
	});

	it("reports no selection change while held, and the current one once released", () => {
		const { input, handlers, select } = setup();
		select(6, 9);
		document.dispatchEvent(new Event("selectionchange"));
		vi.advanceTimersByTime(SETTLE_MS);
		input.hold(true);
		document.getSelection()?.removeAllRanges();
		document.dispatchEvent(new Event("selectionchange"));
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 1 });
		input.hold(false);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(handlers.selection).toHaveBeenLastCalledWith(null);
	});

	it("reports a two-finger tap", () => {
		const { target, handlers } = setup();
		const fingers = [
			{ x: 20, y: 10, id: 0 },
			{ x: 120, y: 10, id: 1 },
		];
		target.dispatchEvent(touchEvent("touchstart", fingers));
		target.dispatchEvent(touchEvent("touchend", [], fingers));
		expect(handlers.twoFingerTap).toHaveBeenCalledOnce();
	});

	it("turns the page while a selection drag holds at the edge, and the selection extends onto it", () => {
		const edgeTurn = vi.fn(() => true);
		const { target, handlers, select } = setup({ edgeTurn });
		target.dispatchEvent(pointer("pointerdown", at(1)));
		select(1, 3);
		target.dispatchEvent(pointer("pointermove", 215, { buttons: 1 }));
		vi.advanceTimersByTime(EDGE_HOLD_MS - 1);
		expect(edgeTurn).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(edgeTurn).toHaveBeenCalledWith(1);
		document.dispatchEvent(pointer("pointerup", 215));
		vi.advanceTimersByTime(SETTLE_MS);
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 0, end: 3 });
		vi.advanceTimersByTime(EDGE_HOLD_MS * 2);
		expect(edgeTurn).toHaveBeenCalledOnce();
	});

	describe("annotation taps", () => {
		const tapOn = (el: Element, char: number, moveTo = char) => {
			el.dispatchEvent(pointer("pointerdown", at(char)));
			const click = new MouseEvent("click", {
				clientX: at(moveTo),
				clientY: 10,
				bubbles: true,
				cancelable: true,
			});
			el.dispatchEvent(click);
			return click;
		};

		it("a tap the handler takes never reaches the page layout's turn below nor the word tap", () => {
			const annotationTap = vi.fn(() => true);
			const { section, handlers } = setup({ annotationTap });
			const turn = vi.fn();
			section.el.addEventListener("click", turn);
			const click = tapOn(section.el, 12);
			expect(annotationTap).toHaveBeenCalledWith(2, at(12), 10);
			expect(turn).not.toHaveBeenCalled();
			expect(handlers.wordTap).not.toHaveBeenCalled();
			expect(click.defaultPrevented).toBe(true);
		});

		it("a tap it declines turns and moves as before", () => {
			const annotationTap = vi.fn(() => false);
			const { section, handlers } = setup({ annotationTap });
			const turn = vi.fn();
			section.el.addEventListener("click", turn);
			tapOn(section.el, 12);
			expect(turn).toHaveBeenCalledOnce();
			expect(handlers.wordTap).toHaveBeenCalledWith(2);
		});

		it("LESE-245: a tap that opened nothing reaches `tap` after the word tap; one that opened a note does not", () => {
			const calls: string[] = [];
			const opens = { value: false };
			const { section } = setup({
				annotationTap: () => opens.value,
				wordTap: () => calls.push("word"),
				tap: (x) => calls.push(`tap ${x}`),
			});
			tapOn(section.el, 12);
			expect(calls).toEqual(["word", `tap ${at(12)}`]);
			opens.value = true;
			tapOn(section.el, 12);
			expect(calls).toHaveLength(2);
		});

		it("a drag, or the click that ends a selection, is no annotation tap", () => {
			const annotationTap = vi.fn(() => true);
			const { section, select } = setup({ annotationTap });
			tapOn(section.el, 2, 12);
			select(0, 5);
			// A browser collapses the selection on mousedown, before the click that ends it.
			section.el.dispatchEvent(pointer("pointerdown", at(2)));
			document.getSelection()?.removeAllRanges();
			section.el.dispatchEvent(
				new MouseEvent("click", { clientX: at(2), clientY: 10, bubbles: true }),
			);
			expect(annotationTap).not.toHaveBeenCalled();
		});

		it("long-press still selects the word when annotation taps are on", () => {
			const annotationTap = vi.fn(() => true);
			const { target, handlers } = setup({ annotationTap });
			target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
			vi.advanceTimersByTime(LONG_PRESS_MS);
			expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 1 });
			expect(annotationTap).not.toHaveBeenCalled();
		});

		it("select() selects the words and reports them as the selection", () => {
			const { input, handlers } = setup();
			expect(input.select({ start: 1, end: 2 })).toBe(true);
			expect(document.getSelection()?.toString()).toBe("beta gamma");
			expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 2 });
		});
	});
});

describe("swipe turns (page layout)", () => {
	const drag = (target: HTMLElement, from: number, to: number, y = 10, toY = y) => {
		target.dispatchEvent(touchEvent("touchstart", [{ x: from, y, id: 0 }]));
		target.dispatchEvent(
			touchEvent("touchmove", [{ x: (from + to) / 2, y: (y + toY) / 2, id: 0 }]),
		);
		target.dispatchEvent(touchEvent("touchmove", [{ x: to, y: toY, id: 0 }]));
		target.dispatchEvent(touchEvent("touchend", [], [{ x: to, y: toY, id: 0 }]));
	};

	it("a flick left turns forward and one right turns back, past the classic 40px", () => {
		const swipe = vi.fn();
		const { target } = setup({ swipe });
		drag(target, 150, 100);
		drag(target, 100, 150);
		expect(swipe.mock.calls).toEqual([[1], [-1]]);
	});

	it("a short drag, a vertical drag, and a tap turn nothing; a swipe fires no word tap", () => {
		const swipe = vi.fn();
		const { target, handlers } = setup({ swipe });
		drag(target, 150, 115);
		drag(target, 150, 140, 10, 200);
		drag(target, 150, 150);
		expect(swipe).not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointerdown", 150, { pointerType: "touch" }));
		drag(target, 150, 60);
		target.dispatchEvent(new MouseEvent("click", { clientX: 60, clientY: 10, bubbles: true }));
		expect(swipe).toHaveBeenCalledOnce();
		expect(handlers.wordTap).not.toHaveBeenCalled();
	});

	it("a drag after the long press selected a word extends the selection, never turns", () => {
		const swipe = vi.fn();
		const { target, handlers } = setup({ swipe });
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		target.dispatchEvent(touchEvent("touchmove", [{ x: at(7) + 80, y: 10, id: 0 }]));
		target.dispatchEvent(touchEvent("touchend", [], [{ x: at(7) + 80, y: 10, id: 0 }]));
		expect(swipe).not.toHaveBeenCalled();
		expect(handlers.selection).toHaveBeenLastCalledWith({ start: 1, end: 1 });
	});

	it("a swipe clears a selection it starts on, as on the classic page view", () => {
		const swipe = vi.fn();
		const { target, handlers, select } = setup({ swipe });
		select(6, 10);
		vi.advanceTimersByTime(SETTLE_MS);
		drag(target, 150, 90);
		expect(swipe).toHaveBeenCalledWith(1);
		expect(document.getSelection()?.isCollapsed).toBe(true);
		expect(handlers.selection).toHaveBeenLastCalledWith(null);
	});

	it("a second finger before the lock is a pinch: no turn", () => {
		const swipe = vi.fn();
		const { target } = setup({ swipe });
		const fingers = [
			{ x: 150, y: 10, id: 0 },
			{ x: 60, y: 200, id: 1 },
		];
		target.dispatchEvent(touchEvent("touchstart", [fingers[0]]));
		target.dispatchEvent(touchEvent("touchstart", fingers, [fingers[1]]));
		target.dispatchEvent(
			touchEvent("touchmove", [
				{ x: 90, y: 10, id: 0 },
				{ x: 20, y: 260, id: 1 },
			]),
		);
		target.dispatchEvent(
			touchEvent(
				"touchend",
				[],
				[
					{ x: 90, y: 10, id: 0 },
					{ x: 20, y: 260, id: 1 },
				],
			),
		);
		expect(swipe).not.toHaveBeenCalled();
	});
});
