import { BOOK_FORMAT_VERSION, textOffset, WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import type { NavigationSink } from "../layout";
import { createPageLayout } from "../page-layout";
import { scrollEnd } from "../scroll-end";
import { createScrollLayout } from "../scroll-layout";

const sinkOf = () =>
	({
		press: vi.fn(),
		release: vi.fn(),
		wheel: vi.fn(),
		key: vi.fn(),
		scroll: vi.fn(),
		scrollEnd: vi.fn(),
		turn: vi.fn(),
		relayout: vi.fn(),
		rested: vi.fn(),
	}) satisfies NavigationSink;

function pages() {
	const text = "one two three four five six";
	const model = buildBookModel(text, null, WordIndex.build(text));
	const layout = createPageLayout(new BookRenderer(model, {}), {
		animate: false,
		yieldToBrowser: async () => {},
	});
	const host = document.createElement("div");
	Object.defineProperty(host, "clientWidth", { value: 400 });
	document.body.append(host);
	vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1200);
	layout.render(host);
	layout.goToWord({ word: 0, offsetPx: 0 });
	const sink = sinkOf();
	layout.onUserNavigate(sink);
	const toLastPage = () => {
		while (layout.turn(1));
		sink.turn.mockClear();
	};
	return { layout, sink, toLastPage };
}

describe("the page after a text book's last page", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it("opens on a turn on from the last page, holds no position, and a turn back closes it", () => {
		const { layout, sink, toLastPage } = pages();
		layout.end.append(document.createElement("p"));
		toLastPage();
		expect(layout.end.hidden).toBe(false);
		const { page } = layout.where();
		expect(layout.turn(1)).toBe(false);
		expect(layout.end.hidden).toBe(false);
		expect(layout.turn(-1)).toBe(true);
		expect(layout.end.hidden).toBe(true);
		expect(layout.where().page).toBe(page);
		expect(sink.turn).not.toHaveBeenCalled();
		layout.destroy();
	});

	it("stays shut with nothing to offer, for a quiet turn, and on a jump", () => {
		const { layout, toLastPage } = pages();
		toLastPage();
		expect(layout.end.hidden).toBe(true);
		layout.end.append(document.createElement("p"));
		layout.turn(1, true);
		expect(layout.end.hidden).toBe(true);
		layout.turn(1);
		expect(layout.end.hidden).toBe(false);
		layout.goToWord({ word: 0, offsetPx: 0 });
		expect(layout.end.hidden).toBe(true);
		layout.destroy();
	});

	it.each([
		"a",
		"img",
		"button",
	])("leaves a click on an %s to it: no turn from its tap zone", (tag) => {
		const { layout, sink } = pages();
		const view = layout.end.closest(".lf-pages") as HTMLElement;
		vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
		const control = layout.end.appendChild(document.createElement(tag));
		const inner = control.appendChild(document.createElement("span"));
		const before = layout.where().page;
		inner.dispatchEvent(new MouseEvent("click", { clientX: 290, clientY: 10, bubbles: true }));
		expect(layout.where().page).toBe(before);
		expect(sink.turn).not.toHaveBeenCalled();
		layout.end.dispatchEvent(new MouseEvent("click", { clientX: 290, clientY: 10, bubbles: true }));
		expect(sink.turn).toHaveBeenCalledOnce();
		layout.destroy();
	});

	it("shuts when its offer goes away while it is open, leaving the last page on show", async () => {
		const { layout, sink, toLastPage } = pages();
		const offer = document.createElement("p");
		layout.end.append(offer);
		toLastPage();
		const { page } = layout.where();
		expect(layout.end.hidden).toBe(false);
		offer.remove();
		await new Promise((resolve) => setTimeout(resolve));
		expect(layout.end.hidden).toBe(true);
		expect(layout.where().page).toBe(page);
		expect(sink.turn).not.toHaveBeenCalled();
		layout.destroy();
	});
});

function scroll() {
	const text = "w0 w1 w2 w3";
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
	const viewport = host.querySelector(".lf-scroll") as HTMLElement;
	const endOf = (sectionCount: number) => {
		const end = scrollEnd(layout, host, sectionCount);
		if (!end) throw new Error("no scroll viewport");
		return end;
	};
	return { layout, viewport, model, endOf };
}

describe("the block after a text book's last line", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it("sits after the text, shown only while the book's last section is in the DOM", async () => {
		const { layout, viewport, model, endOf } = scroll();
		const shownBefore = endOf(model.sections.length + 1);
		const end = endOf(model.sections.length);
		layout.goToWord({ word: 0, offsetPx: 0 });
		await layout.settled();
		expect(viewport.lastElementChild).toBe(end.el);
		expect(end.el.hidden).toBe(false);
		expect(shownBefore.el.hidden).toBe(true);
		end.destroy();
		expect(end.el.isConnected).toBe(false);
		layout.destroy();
	});

	it("adds no room to a seek, so a seek stops where the text ends", async () => {
		const { layout, model, endOf } = scroll();
		const end = endOf(model.sections.length);
		layout.goToWord({ word: 0, offsetPx: 0 });
		await layout.settled();
		let hiddenWhileSeeking: HTMLElement["hidden"] | undefined;
		const seek = () => {
			hiddenWhileSeeking = end.el.hidden;
			return 120;
		};
		const view = end.view({ sample: () => null, offsetOf: () => null, seek, height: () => 800 });
		expect(view.seek({ word: 3, offsetPx: 0 })).toBe(120);
		expect(hiddenWhileSeeking).toBe(true);
		expect(end.el.hidden).toBe(false);
		layout.destroy();
	});

	it("leaves the end of the book where the text stops scrolling", () => {
		const { layout, viewport, model, endOf } = scroll();
		const end = endOf(model.sections.length);
		Object.defineProperty(viewport, "scrollHeight", { value: 1300 });
		Object.defineProperty(viewport, "clientHeight", { value: 800 });
		Object.defineProperty(end.el, "offsetHeight", { value: 300 });
		let top = 198;
		Object.defineProperty(viewport, "scrollTop", { get: () => top });
		expect(end.atEnd()).toBe(false);
		top = 200;
		expect(end.atEnd()).toBe(true);
		top = 500;
		expect(end.atEnd()).toBe(true);
		layout.destroy();
	});

	it("samples and measures a scroll into the block as the text's end, so it moves no position", () => {
		const { layout, viewport, model, endOf } = scroll();
		const end = endOf(model.sections.length);
		Object.defineProperty(viewport, "scrollHeight", { value: 1300 });
		Object.defineProperty(viewport, "clientHeight", { value: 800 });
		Object.defineProperty(end.el, "offsetHeight", { value: 300 });
		vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 400, 800));
		let top = 200;
		Object.defineProperty(viewport, "scrollTop", { get: () => top });
		const sample = vi.spyOn(layout, "sample").mockReturnValue({ word: 3, offsetPx: 12 });
		const base = { sample, offsetOf: () => 12, seek: () => null, height: () => 800 };
		const view = end.view(base);
		expect(view.offsetOf(3)).toBe(12);
		view.sample();
		expect(sample).toHaveBeenLastCalledWith(40);
		top = 450;
		expect(view.offsetOf(3)).toBe(262);
		view.sample();
		expect(sample).toHaveBeenLastCalledWith(-210);
		expect(view.atEnd?.()).toBe(true);
		layout.destroy();
	});
});
