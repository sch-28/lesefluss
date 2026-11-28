import { BOOK_FORMAT_VERSION, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import { createIntent } from "../../position/intent";
import type { NavigationSink } from "../layout";
import { createScrollLayout } from "../scroll-layout";
import { MOUSE_SCROLL_QUIET_MS, OWN_DEBOUNCE_MS } from "../scroll-presses";

function mount() {
	const text = "w0 w1 w2 w3 w4 w5";
	const markup = {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks: [{ kind: "paragraph", start: textOffset(0), end: textOffset(text.length) }],
		marks: [],
		headings: [],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	};
	const model = buildBookModel(text, JSON.stringify(markup), WordIndex.build(text));
	const layout = createScrollLayout(new BookRenderer(model, {}));
	const host = document.createElement("div");
	document.body.append(host);
	layout.render(host);
	const sink = {
		press: vi.fn(),
		release: vi.fn(),
		wheel: vi.fn(),
		key: vi.fn(),
		scroll: vi.fn(),
		scrollEnd: vi.fn(),
		turn: vi.fn(),
		relayout: vi.fn(),
		rested: vi.fn(),
	} satisfies NavigationSink;
	layout.onUserNavigate(sink);
	const viewport = host.querySelector(".lf-scroll") as HTMLElement;
	return { layout, sink, viewport };
}

const pointer = (type: string, pointerType: string, buttons = 0, button = 0) =>
	new PointerEvent(type, { pointerType, bubbles: true, buttons, button });

/** `touches`: the identifiers of every finger on the screen after the event; `changed`: the event's own. */
const touch = (type: string, touches: number[], changed: number[]) => {
	const list = (ids: number[]) => ids.map((identifier) => ({ identifier }));
	const event = new Event(type);
	Object.defineProperties(event, {
		touches: { value: list(touches) },
		changedTouches: { value: list(changed) },
	});
	return event;
};

/** Runs `body` in a window without scrollend, as Safari before 26.2. */
function withoutScrollEnd(body: () => void) {
	let owner: object | null = window;
	const ownDescriptor = (o: object | null) =>
		o && Object.getOwnPropertyDescriptor(o, "onscrollend");
	while (owner && !ownDescriptor(owner)) owner = Object.getPrototypeOf(owner);
	const descriptor = ownDescriptor(owner);
	if (owner) Reflect.deleteProperty(owner, "onscrollend");
	try {
		expect("onscrollend" in window).toBe(false);
		body();
	} finally {
		if (owner && descriptor) Object.defineProperty(owner, "onscrollend", descriptor);
	}
}

describe("scroll layout input", () => {
	let destroy = () => {};
	afterEach(() => {
		destroy();
		vi.useRealTimers();
	});

	it("I2j: a touch pointercancel at pan start is ignored; the touch's own end releases", () => {
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(touch("touchstart", [0], [0]));
		viewport.dispatchEvent(pointer("pointerdown", "touch"));
		window.dispatchEvent(pointer("pointercancel", "touch"));
		expect(sink.press).toHaveBeenCalledTimes(1);
		expect(sink.release, "the browser's pan cancel ends no press").not.toHaveBeenCalled();
		viewport.dispatchEvent(touch("touchend", [], [0]));
		expect(sink.release).toHaveBeenCalledTimes(1);
	});

	it("I2n: presses follow the fingers that touched the view: a lost touchend, a cancel of two touches, a finger on a bar, a blur", () => {
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(touch("touchstart", [1], [1]));
		viewport.dispatchEvent(touch("touchstart", [2], [2]));
		expect(sink.release, "the first finger's lost end is released").toHaveBeenCalledTimes(1);
		expect(sink.press).toHaveBeenCalledTimes(2);
		viewport.dispatchEvent(touch("touchstart", [2, 3], [3]));
		viewport.dispatchEvent(touch("touchcancel", [], [2, 3]));
		expect(sink.release, "one cancel ends both fingers").toHaveBeenCalledTimes(3);
		viewport.dispatchEvent(touch("touchend", [], [3]));
		expect(sink.release).toHaveBeenCalledTimes(3);

		viewport.dispatchEvent(touch("touchstart", [9, 4], [4]));
		expect(sink.press, "a finger resting on a bar is no press on the view").toHaveBeenCalledTimes(
			4,
		);
		viewport.dispatchEvent(touch("touchend", [9], [4]));
		expect(sink.release).toHaveBeenCalledTimes(4);
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(sink.scrollEnd, "the rest after the lift is saved").toHaveBeenCalled();

		viewport.dispatchEvent(touch("touchstart", [5], [5]));
		window.dispatchEvent(new Event("blur"));
		expect(sink.release, "a blur ends the touch").toHaveBeenCalledTimes(5);
		viewport.dispatchEvent(touch("touchstart", [6], [6]));
		Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
		Reflect.deleteProperty(document, "visibilityState");
		expect(sink.release, "a hidden page ends the touch").toHaveBeenCalledTimes(6);

		viewport.dispatchEvent(touch("touchstart", [0], [0]));
		viewport.dispatchEvent(touch("touchstart", [0], [0]));
		viewport.dispatchEvent(touch("touchend", [], [0]));
		expect(sink.release, "a reused identifier is one finger").toHaveBeenCalledTimes(7);
	});

	it("N24: a scroll event where the last scroll ended moves nothing and continues no gesture", () => {
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.scrollTop = 30;
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(sink.scroll).toHaveBeenCalledTimes(1);
		viewport.dispatchEvent(new Event("scroll"));
		expect(sink.scroll, "Chrome's trailing scroll at the rest is no scroll").toHaveBeenCalledTimes(
			1,
		);
		viewport.scrollTop = 60;
		viewport.dispatchEvent(new Event("scroll"));
		expect(sink.scroll, "a scroll that moves is one").toHaveBeenCalledTimes(2);
	});

	it("N23: the view is at the end once its scroll top reaches the last screen", () => {
		const { layout, viewport } = mount();
		destroy = () => layout.destroy();
		Object.defineProperties(viewport, {
			scrollHeight: { value: 3000, configurable: true },
			clientHeight: { value: 800, configurable: true },
		});
		viewport.scrollTop = 2100;
		expect(layout.atEnd?.()).toBe(false);
		viewport.scrollTop = 2200;
		expect(layout.atEnd?.()).toBe(true);
	});

	it("I2p: without scrollend a scroll ends once it is quiet, once, and never under a finger", () => {
		vi.useFakeTimers();
		withoutScrollEnd(() => {
			const { layout, sink, viewport } = mount();
			destroy = () => layout.destroy();
			viewport.dispatchEvent(new Event("wheel"));
			viewport.dispatchEvent(new Event("scroll"));
			vi.advanceTimersByTime(OWN_DEBOUNCE_MS - 50);
			viewport.dispatchEvent(new Event("scroll"));
			vi.advanceTimersByTime(OWN_DEBOUNCE_MS - 10);
			expect(sink.scrollEnd, "a scroll still running is not ended").not.toHaveBeenCalled();
			vi.advanceTimersByTime(11);
			expect(sink.scrollEnd, "the quiet frames come after the debounce").not.toHaveBeenCalled();
			vi.advanceTimersByTime(89);
			expect(sink.scrollEnd).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(1000);
			expect(sink.scrollEnd, "never twice for one scroll").toHaveBeenCalledTimes(1);

			viewport.dispatchEvent(touch("touchstart", [1], [1]));
			viewport.scrollTop = 40;
			viewport.dispatchEvent(new Event("scroll"));
			vi.advanceTimersByTime(1000);
			expect(sink.scrollEnd, "a held finger's scroll is not over").toHaveBeenCalledTimes(1);
			viewport.dispatchEvent(touch("touchend", [], [1]));
			vi.advanceTimersByTime(1000);
			expect(sink.scrollEnd).toHaveBeenCalledTimes(2);
		});
	});

	it("I4b: a mouse move with no button down releases a press whose pointerup was lost", () => {
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(pointer("pointerdown", "mouse", 1));
		window.dispatchEvent(pointer("pointermove", "mouse", 1));
		expect(sink.release).not.toHaveBeenCalled();
		window.dispatchEvent(pointer("pointermove", "mouse", 0));
		expect(sink.release).toHaveBeenCalledTimes(1);
		window.dispatchEvent(pointer("pointerup", "mouse"));
		expect(sink.release, "the late pointerup releases nothing twice").toHaveBeenCalledTimes(1);
	});

	it("I4d: a mouse drag's scroll with no scrollend after the release ends once it is quiet", () => {
		vi.useFakeTimers();
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(pointer("pointerdown", "mouse", 1));
		viewport.dispatchEvent(new Event("scroll"));
		window.dispatchEvent(pointer("pointerup", "mouse"));
		vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS - 50);
		viewport.dispatchEvent(new Event("scroll"));
		vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS - 50);
		expect(sink.scrollEnd, "a scroll still running is not ended").not.toHaveBeenCalled();
		vi.advanceTimersByTime(50);
		expect(sink.scrollEnd).toHaveBeenCalledTimes(1);
	});

	describe("I4c: a middle-click autoscroll", () => {
		/** The layout's reports go to a real intent; the events are watchMousePresses' recording. */
		function withIntent() {
			const mounted = mount();
			destroy = () => mounted.layout.destroy();
			const intent = createIntent();
			const verdicts: string[] = [];
			mounted.sink.press.mockImplementation(() => intent.press());
			mounted.sink.release.mockImplementation(() => verdicts.push(intent.release()));
			mounted.sink.scroll.mockImplementation(() => intent.scroll());
			mounted.sink.scrollEnd.mockImplementation((top: number) =>
				verdicts.push(intent.scrollEnd(top)),
			);
			return { ...mounted, intent, verdicts };
		}
		const middleClick = (viewport: HTMLElement) => {
			viewport.dispatchEvent(pointer("pointerdown", "mouse", 4, 1));
			window.dispatchEvent(pointer("pointerup", "mouse", 0, 1));
		};
		const autoscroll = (viewport: HTMLElement) => {
			for (let i = 0; i < 5; i++) {
				window.dispatchEvent(pointer("pointermove", "mouse", 0, -1));
				viewport.dispatchEvent(new Event("scroll"));
			}
		};

		it("I4c: its rest, after the click that stops it, is the user's scroll end", () => {
			const { viewport, intent, verdicts } = withIntent();
			middleClick(viewport);
			autoscroll(viewport);
			expect(intent.inGesture(), "the autoscroll is a gesture while it runs").toBe(true);
			window.dispatchEvent(pointer("pointerup", "mouse", 0, 0));
			viewport.dispatchEvent(new Event("scrollend"));
			expect(verdicts.at(-1)).toBe("user");
			expect(
				verdicts.filter((v) => v === "user"),
				"one end",
			).toHaveLength(1);
			expect(intent.inGesture()).toBe(false);
		});

		it("I4c: the click that stops it ends it when no scrollend follows", () => {
			vi.useFakeTimers();
			const { viewport, intent, verdicts } = withIntent();
			middleClick(viewport);
			autoscroll(viewport);
			window.dispatchEvent(pointer("pointerup", "mouse", 0, 0));
			vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS);
			expect(verdicts.at(-1)).toBe("user");
			expect(intent.inGesture()).toBe(false);
		});

		it("I4c: its rest after Esc, which only a scrollend shows, is the user's scroll end", () => {
			const { viewport, verdicts } = withIntent();
			middleClick(viewport);
			autoscroll(viewport);
			viewport.dispatchEvent(new Event("scrollend"));
			expect(verdicts.at(-1)).toBe("user");
		});

		it("I4c: an autoscroll stopped before it scrolled, which sends no scrollend, ends when the window loses focus", () => {
			const { viewport, intent } = withIntent();
			middleClick(viewport);
			window.dispatchEvent(pointer("pointermove", "mouse", 0, -1));
			expect(intent.inGesture()).toBe(true);
			window.dispatchEvent(new Event("blur"));
			expect(intent.inGesture()).toBe(false);
		});

		it("I4c: a middle click that starts no autoscroll holds nothing: its auxclick ends it", () => {
			const { viewport, sink, intent } = withIntent();
			middleClick(viewport);
			window.dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
			window.dispatchEvent(pointer("pointermove", "mouse", 0, -1));
			expect(sink.press).toHaveBeenCalledTimes(1);
			expect(intent.inGesture()).toBe(false);
		});

		it("I4c: a scroll the mouse did not steer after a middle click stays no user scroll", () => {
			const { viewport, intent, verdicts } = withIntent();
			middleClick(viewport);
			viewport.dispatchEvent(new Event("scroll"));
			viewport.dispatchEvent(new Event("scrollend"));
			expect(verdicts.at(-1)).toBe("foreign");
			expect(intent.inGesture()).toBe(false);
		});

		it("I4c: a middle drag ends at its own release, as a scrollbar drag", () => {
			const { viewport, verdicts, sink } = withIntent();
			viewport.dispatchEvent(pointer("pointerdown", "mouse", 4, 1));
			window.dispatchEvent(pointer("pointermove", "mouse", 4, -1));
			viewport.dispatchEvent(new Event("scroll"));
			window.dispatchEvent(pointer("pointerup", "mouse", 0, 1));
			window.dispatchEvent(pointer("pointermove", "mouse", 0, -1));
			expect(sink.press, "the release starts no autoscroll hold").toHaveBeenCalledTimes(1);
			viewport.dispatchEvent(new Event("scrollend"));
			expect(verdicts.at(-1)).toBe("user");
		});
	});

	it("I4d: a real scrollend after the release leaves nothing to end later", () => {
		vi.useFakeTimers();
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(pointer("pointerdown", "mouse", 1));
		viewport.dispatchEvent(new Event("scroll"));
		window.dispatchEvent(pointer("pointerup", "mouse"));
		viewport.dispatchEvent(new Event("scrollend"));
		vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS * 2);
		expect(sink.scrollEnd).toHaveBeenCalledTimes(1);
	});
});
