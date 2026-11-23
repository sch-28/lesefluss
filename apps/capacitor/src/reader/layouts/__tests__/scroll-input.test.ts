import { BOOK_FORMAT_VERSION, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import { createIntent } from "../../position/intent";
import type { NavigationSink } from "../layout";
import { createScrollLayout } from "../scroll-layout";
import { MOUSE_SCROLL_QUIET_MS } from "../scroll-presses";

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

describe("scroll layout input", () => {
	let destroy = () => {};
	afterEach(() => {
		destroy();
		vi.useRealTimers();
	});

	it("I2j: a touch pointercancel at pan start is ignored; the touch's own end releases", () => {
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(new Event("touchstart"));
		viewport.dispatchEvent(pointer("pointerdown", "touch"));
		window.dispatchEvent(pointer("pointercancel", "touch"));
		expect(sink.press).toHaveBeenCalledTimes(1);
		expect(sink.release, "the browser's pan cancel ends no press").not.toHaveBeenCalled();
		viewport.dispatchEvent(new Event("touchend"));
		expect(sink.release).toHaveBeenCalledTimes(1);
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
