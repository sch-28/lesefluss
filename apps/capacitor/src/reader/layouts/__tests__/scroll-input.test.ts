import { BOOK_FORMAT_VERSION, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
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

const pointer = (type: string, pointerType: string, buttons = 0) =>
	new PointerEvent(type, { pointerType, bubbles: true, buttons });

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

	it("I4c: a middle-click autoscroll, its scroll going on after the release and the click that stops it, ends once it is quiet", () => {
		vi.useFakeTimers();
		const { layout, sink, viewport } = mount();
		destroy = () => layout.destroy();
		viewport.dispatchEvent(pointer("pointerdown", "mouse", 4));
		window.dispatchEvent(pointer("pointerup", "mouse"));
		for (let i = 0; i < 5; i++) {
			viewport.dispatchEvent(new Event("scroll"));
			vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS - 100);
		}
		expect(sink.scrollEnd, "the autoscroll still runs").not.toHaveBeenCalled();
		viewport.dispatchEvent(pointer("pointerdown", "mouse", 1));
		window.dispatchEvent(pointer("pointerup", "mouse"));
		vi.advanceTimersByTime(MOUSE_SCROLL_QUIET_MS);
		expect(sink.scrollEnd).toHaveBeenCalledTimes(1);
		expect(sink.press).toHaveBeenCalledTimes(2);
		expect(sink.release).toHaveBeenCalledTimes(2);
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
