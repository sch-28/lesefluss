import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { sectionsEmitter } from "../../layouts/layout";
import { attachInput, EDGE_HOLD_MS, type InputHandlers } from "../attach-input";
import type { ShownSelection } from "../selection";
import { CHAR_PX, mountedLine } from "./input-fixture";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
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
	const selection = vi.fn<(shown: ShownSelection | null) => void>();
	const handlers = { twoFingerTap: vi.fn(), selection, wordTap: vi.fn(), ...extra };
	const input = attachInput(
		target,
		{ onSectionsChange: sectionsEmitter(() => [section]).subscribe },
		handlers,
	);
	const shown = () => selection.mock.lastCall?.[0];
	const words = () => shown()?.words ?? null;
	return { section, node, target, handlers, input, shown, words };
}

const at = (char: number) => char * CHAR_PX + 3;
const press = (target: HTMLElement, char: number) => {
	target.dispatchEvent(touchEvent("touchstart", [{ x: at(char), y: 10, id: 0 }]));
	vi.advanceTimersByTime(LONG_PRESS_MS);
};
const moveTo = (target: HTMLElement, x: number) =>
	target.dispatchEvent(touchEvent("touchmove", [{ x, y: 10, id: 0 }]));
const lift = (target: HTMLElement, x: number) =>
	target.dispatchEvent(touchEvent("touchend", [], [{ x, y: 10, id: 0 }]));

describe("book input", () => {
	it("long-press selects the word under the finger and reports it, moving until the finger lifts", () => {
		const { target, shown } = setup();
		press(target, 7);
		expect(shown()).toMatchObject({ words: { start: 1, end: 1 }, moving: true });
		lift(target, at(7));
		expect(shown()).toMatchObject({ words: { start: 1, end: 1 }, moving: false });
	});

	it("LESE-274: hold and move extends word by word, both ways, and never starts the browser's selection", () => {
		const { target, shown, words } = setup();
		const selectstart = new Event("selectstart", { cancelable: true });
		target.dispatchEvent(selectstart);
		expect(selectstart.defaultPrevented).toBe(true);
		const dragstart = new Event("dragstart", { cancelable: true });
		target.dispatchEvent(dragstart);
		expect(dragstart.defaultPrevented, "the WebView would drag the word away").toBe(true);
		press(target, 7);
		const menu = new Event("contextmenu", { cancelable: true, bubbles: true });
		target.dispatchEvent(menu);
		expect(menu.defaultPrevented).toBe(true);
		const { id } = shown() as ShownSelection;
		moveTo(target, at(18));
		expect(words()).toEqual({ start: 1, end: 3 });
		moveTo(target, at(1));
		expect(words()).toEqual({ start: 0, end: 1 });
		lift(target, at(1));
		expect(shown()).toMatchObject({ id, moving: false });
		expect(document.getSelection()?.isCollapsed ?? true).toBe(true);
	});

	it("LESE-274: once long-pressed, the finger's move cannot scroll the book", () => {
		const { target } = setup();
		const scroll = (x = at(7) + 2) => {
			const move = Object.assign(new Event("touchmove", { cancelable: true, bubbles: true }), {
				touches: [toTouch({ x, y: 10, id: 0 })],
			});
			target.dispatchEvent(move);
			return move.defaultPrevented;
		};
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		expect(scroll()).toBe(false);
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(scroll(at(14))).toBe(true);
		lift(target, at(14));
		expect(scroll()).toBe(false);
	});

	it("LESE-274: a long press on a saved highlight selects it whole, and moving the finger leaves it whole", () => {
		const highlightAt = vi.fn((word: number) => (word === 2 ? { start: 1, end: 2 } : null));
		const { target, shown, words } = setup({ highlightAt });
		press(target, 12);
		expect(shown()).toMatchObject({ words: { start: 1, end: 2 }, moving: false });
		moveTo(target, at(19));
		lift(target, at(19));
		expect(words()).toEqual({ start: 1, end: 2 });
	});

	it("LESE-274: a handle's drag moves that end only, and lets go on pointerup", () => {
		const { input, shown, words } = setup();
		input.select({ start: 1, end: 2 });
		const { id } = shown() as ShownSelection;
		input.grab("end", pointer("pointerdown", at(15), { cancelable: true }));
		expect(shown()?.moving).toBe(true);
		window.dispatchEvent(pointer("pointermove", at(19)));
		expect(words()).toEqual({ start: 1, end: 3 });
		window.dispatchEvent(pointer("pointermove", at(2)));
		expect(words()).toEqual({ start: 0, end: 1 });
		window.dispatchEvent(pointer("pointerup", at(2)));
		expect(shown()).toMatchObject({ id, words: { start: 0, end: 1 }, moving: false });
		window.dispatchEvent(pointer("pointermove", at(19)));
		expect(words()).toEqual({ start: 0, end: 1 });
		input.grab("start", pointer("pointerdown", at(1), { cancelable: true }));
		window.dispatchEvent(pointer("pointermove", at(12)));
		window.dispatchEvent(pointer("pointerup", at(12)));
		expect(words()).toEqual({ start: 1, end: 2 });
	});

	it("LESE-274: the tap that ends a selection only ends it, and the press that made one is no tap", () => {
		const annotationTap = vi.fn(() => false);
		const { target, handlers, input, words } = setup({ annotationTap });
		const tap = (char: number) => {
			target.dispatchEvent(pointer("pointerdown", at(char)));
			const click = new MouseEvent("click", {
				clientX: at(char),
				clientY: 10,
				bubbles: true,
				cancelable: true,
			});
			target.dispatchEvent(click);
			return click;
		};
		input.select({ start: 1, end: 1 });
		expect(tap(12).defaultPrevented).toBe(true);
		expect(words()).toBeNull();
		target.dispatchEvent(pointer("pointerdown", at(7)));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		lift(target, at(7));
		const click = new MouseEvent("click", {
			clientX: at(7),
			clientY: 10,
			bubbles: true,
			cancelable: true,
		});
		target.dispatchEvent(click);
		expect(click.defaultPrevented).toBe(true);
		expect(words()).toEqual({ start: 1, end: 1 });
		expect(annotationTap).not.toHaveBeenCalled();
		expect(handlers.wordTap).not.toHaveBeenCalled();
	});

	it("a press that moves is a scroll, not a long-press", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(touchEvent("touchstart", [{ x: at(7), y: 10, id: 0 }]));
		target.dispatchEvent(touchEvent("touchmove", [{ x: at(7), y: 60, id: 0 }]));
		vi.advanceTimersByTime(LONG_PRESS_MS);
		expect(handlers.selection).not.toHaveBeenCalled();
	});

	it("a mouse drag selects whole words, settles on release and clears on Escape", () => {
		const { target, handlers, shown } = setup();
		target.dispatchEvent(pointer("pointerdown", at(2)));
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1 }));
		expect(shown()).toMatchObject({ words: { start: 0, end: 2 }, moving: true });
		document.dispatchEvent(pointer("pointerup", at(13)));
		expect(shown()).toMatchObject({ words: { start: 0, end: 2 }, moving: false });
		target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(handlers.selection).toHaveBeenLastCalledWith(null);
	});

	it("reports a word tap only after its own press on the same word", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10 }));
		expect(handlers.wordTap).not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointerdown", at(12)));
		target.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10 }));
		expect(handlers.wordTap).toHaveBeenCalledWith(2);
	});

	it.each(["a", "img", "button"])("leaves a tap on an %s to it: no word tap and no tap", (tag) => {
		const tap = vi.fn();
		const { target, handlers } = setup({ tap });
		const control = document.createElement(tag);
		const inner = control.appendChild(document.createElement("span"));
		target.append(control);
		inner.dispatchEvent(pointer("pointerdown", at(12)));
		inner.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10, bubbles: true }));
		expect(handlers.wordTap).not.toHaveBeenCalled();
		expect(tap).not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointerdown", at(12)));
		target.dispatchEvent(new MouseEvent("click", { clientX: at(12), clientY: 10 }));
		expect(tap).toHaveBeenCalledOnce();
	});

	it("a tap's word is the one under the press, though the click lands a few pixels on", () => {
		const { target, handlers } = setup();
		target.dispatchEvent(pointer("pointerdown", 103));
		target.dispatchEvent(new MouseEvent("click", { clientX: 110, clientY: 10 }));
		expect(handlers.wordTap).toHaveBeenCalledWith(1);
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
		const { target, words } = setup({ edgeTurn });
		press(target, 1);
		moveTo(target, 215);
		vi.advanceTimersByTime(EDGE_HOLD_MS - 1);
		expect(edgeTurn).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(edgeTurn).toHaveBeenCalledWith(1);
		lift(target, 215);
		expect(words()).toEqual({ start: 0, end: 3 });
		vi.advanceTimersByTime(EDGE_HOLD_MS * 2);
		expect(edgeTurn).toHaveBeenCalledOnce();
	});

	it("LESE-280: a mouse selection drag held at the bottom or top edge scrolls the view each frame until the button lets go", () => {
		const edgeScroll = vi.fn<(dy: number) => void>();
		const { target, shown } = setup({ edgeScroll });
		target.dispatchEvent(pointer("pointerdown", at(2)));
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1 }));
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1, clientY: 200 }));
		edgeScroll.mockClear();
		vi.advanceTimersByTime(100);
		expect(edgeScroll, "away from the edge nothing scrolls").not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1, clientY: 400 }));
		vi.advanceTimersByTime(100);
		const down = edgeScroll.mock.calls.length;
		expect(down, "a step per frame").toBeGreaterThan(2);
		expect(
			edgeScroll.mock.calls.every(([dy]) => dy === 20),
			"full speed at the outer line",
		).toBe(true);
		edgeScroll.mockClear();
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1, clientY: 6 }));
		vi.advanceTimersByTime(100);
		expect(
			edgeScroll,
			"the press's own line under the top edge scrolls nothing",
		).not.toHaveBeenCalled();
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1, clientY: 1 }));
		vi.advanceTimersByTime(100);
		expect(
			edgeScroll.mock.lastCall?.[0],
			"past it the top edge scrolls up, slower inside the band",
		).toBe(-19);
		expect(shown()?.moving, "the selection still moves").toBe(true);
		document.dispatchEvent(pointer("pointerup", at(13)));
		const calls = edgeScroll.mock.calls.length;
		vi.advanceTimersByTime(200);
		expect(edgeScroll, "the release stops it").toHaveBeenCalledTimes(calls);
	});

	it("LESE-280: a button that came up where no pointerup reached the view stops the edge scroll; a touch selection never edge-scrolls", () => {
		const edgeScroll = vi.fn<(dy: number) => void>();
		const { target } = setup({ edgeScroll });
		target.dispatchEvent(pointer("pointerdown", at(2)));
		target.dispatchEvent(pointer("pointermove", at(13), { buttons: 1, clientY: 400 }));
		vi.advanceTimersByTime(50);
		expect(edgeScroll).toHaveBeenCalled();
		// Over the header, not the view: the move still ends it.
		document.body.dispatchEvent(pointer("pointermove", at(13), { buttons: 0, clientY: 400 }));
		edgeScroll.mockClear();
		vi.advanceTimersByTime(200);
		expect(edgeScroll).not.toHaveBeenCalled();

		press(target, 1);
		target.dispatchEvent(touchEvent("touchmove", [{ x: at(1), y: 400, id: 0 }]));
		vi.advanceTimersByTime(200);
		expect(edgeScroll).not.toHaveBeenCalled();
		lift(target, at(1));
	});

	it("LESE-274: a handle held at the edge turns too, and at the book's end it stops trying", () => {
		const edgeTurn = vi.fn(() => false);
		const { input } = setup({ edgeTurn });
		input.select({ start: 0, end: 0 });
		input.grab("end", pointer("pointerdown", at(2), { cancelable: true }));
		window.dispatchEvent(pointer("pointermove", 3));
		vi.advanceTimersByTime(EDGE_HOLD_MS * 3);
		expect(edgeTurn.mock.calls).toEqual([[-1]]);
		window.dispatchEvent(pointer("pointerup", 3));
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
			const { section, input } = setup({ annotationTap });
			tapOn(section.el, 2, 12);
			input.select({ start: 0, end: 0 });
			tapOn(section.el, 2);
			expect(annotationTap).not.toHaveBeenCalled();
		});

		it("long-press still selects the word when annotation taps are on", () => {
			const annotationTap = vi.fn(() => true);
			const { target, words } = setup({ annotationTap });
			press(target, 7);
			expect(words()).toEqual({ start: 1, end: 1 });
			expect(annotationTap).not.toHaveBeenCalled();
		});

		it("select() selects the words and reports them as the selection", () => {
			const { input, shown } = setup();
			expect(input.select({ start: 1, end: 2 })).toBe(true);
			expect(input.selection()).toEqual({ start: 1, end: 2 });
			expect(shown()).toMatchObject({ words: { start: 1, end: 2 }, moving: false });
			expect(input.select({ start: 1, end: 9 })).toBe(false);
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
		const { target, words } = setup({ swipe });
		press(target, 7);
		moveTo(target, at(7) + 80);
		lift(target, at(7) + 80);
		expect(swipe).not.toHaveBeenCalled();
		expect(words()).toEqual({ start: 1, end: 2 });
	});

	it("a swipe clears a selection it starts on", () => {
		const swipe = vi.fn();
		const { target, handlers, input } = setup({ swipe });
		input.select({ start: 1, end: 1 });
		drag(target, 150, 90);
		expect(swipe).toHaveBeenCalledWith(1);
		expect(input.selection()).toBeNull();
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

describe("drag turns (page layout, finger-follow)", () => {
	const held = () => ({
		move: vi.fn(),
		release: vi.fn(),
		cancel: vi.fn(),
		play: vi.fn(),
		abort: vi.fn(),
	});
	const start = (target: HTMLElement, x: number) =>
		target.dispatchEvent(touchEvent("touchstart", [{ x, y: 10, id: 0 }]));

	it("hands a locked sideways drag to the page, which follows each move and decides on release", () => {
		const page = held();
		const dragTurn = vi.fn(() => page);
		const swipe = vi.fn();
		const { target } = setup({ swipe, dragTurn });
		start(target, 150);
		moveTo(target, 120);
		moveTo(target, 60);
		lift(target, 50);
		expect(dragTurn).toHaveBeenCalledWith(1);
		expect(page.move.mock.calls.map(([dx]) => dx)).toEqual([-30, -90]);
		expect(page.release).toHaveBeenCalledWith(-100, expect.any(Number));
		expect(swipe).not.toHaveBeenCalled();
	});

	it("a quick release passes the finger's speed; a finger resting before it lifts flicks nothing", () => {
		const page = held();
		const { target } = setup({ swipe: vi.fn(), dragTurn: () => page });
		const at = (type: string, x: number, timeStamp: number) => {
			const touches = type === "touchend" ? [] : [{ x, y: 10, id: 0 }];
			const event = touchEvent(type, touches, [{ x, y: 10, id: 0 }]);
			Object.defineProperty(event, "timeStamp", { value: timeStamp });
			target.dispatchEvent(event);
		};
		at("touchstart", 150, 0);
		at("touchmove", 130, 10);
		at("touchmove", 100, 20);
		at("touchend", 100, 25);
		expect(page.release).toHaveBeenLastCalledWith(-50, -3);
		at("touchstart", 150, 1000);
		at("touchmove", 120, 1010);
		at("touchend", 120, 1500);
		expect(page.release).toHaveBeenLastCalledWith(-30, 0);
	});

	it("keeps following a finger whose node the turn's start removed (a chapter edge re-places the text)", () => {
		const page = held();
		const { target, section } = setup({
			swipe: vi.fn(),
			dragTurn: () => {
				section.el.remove();
				return page;
			},
		});
		const node = section.el;
		const onNode = (type: string, x: number) => {
			const touch = toTouch({ x, y: 10, id: 0 });
			const touches = type === "touchend" ? [] : [touch];
			node.dispatchEvent(
				Object.assign(new Event(type, { bubbles: true }), { touches, changedTouches: [touch] }),
			);
		};
		onNode("touchstart", 150);
		onNode("touchmove", 120);
		expect(target.contains(node)).toBe(false);
		onNode("touchmove", 40);
		onNode("touchend", 30);
		expect(page.move.mock.calls.map(([dx]) => dx)).toEqual([-30, -110]);
		expect(page.release).toHaveBeenCalledWith(-120, expect.any(Number));
		onNode("touchmove", 10);
		expect(page.move, "the removed node's listeners go with the lift").toHaveBeenCalledTimes(2);
	});

	it("a drag to the right holds a turn toward the left side", () => {
		const dragTurn = vi.fn(() => held());
		const { target } = setup({ swipe: vi.fn(), dragTurn });
		start(target, 100);
		moveTo(target, 140);
		expect(dragTurn).toHaveBeenCalledWith(-1);
	});

	it("falls back to the swipe where the page cannot follow", () => {
		const swipe = vi.fn();
		const { target } = setup({ swipe, dragTurn: () => null });
		start(target, 150);
		moveTo(target, 120);
		moveTo(target, 90);
		lift(target, 90);
		expect(swipe).toHaveBeenCalledWith(1);
	});

	it("a cancelled touch slides the page back", () => {
		const page = held();
		const { target } = setup({ swipe: vi.fn(), dragTurn: () => page });
		start(target, 150);
		moveTo(target, 100);
		target.dispatchEvent(touchEvent("touchcancel", []));
		expect(page.cancel).toHaveBeenCalledOnce();
		expect(page.release).not.toHaveBeenCalled();
	});

	it("a vertical drag and a selection drag hold no turn", () => {
		const dragTurn = vi.fn(() => held());
		const { target } = setup({ swipe: vi.fn(), dragTurn });
		target.dispatchEvent(touchEvent("touchstart", [{ x: 150, y: 10, id: 0 }]));
		target.dispatchEvent(touchEvent("touchmove", [{ x: 145, y: 120, id: 0 }]));
		lift(target, 145);
		press(target, 7);
		moveTo(target, at(7) + 80);
		lift(target, at(7) + 80);
		expect(dragTurn).not.toHaveBeenCalled();
	});
});
