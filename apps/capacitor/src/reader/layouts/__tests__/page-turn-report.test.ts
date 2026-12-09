import { WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS } from "@/pages/reader/drag-turn";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import { createPageLayout } from "../page-layout";

function pagesOver(animate: boolean, wordsPerSection?: number, turnStyle?: "page" | "slide") {
	const text = "one two three four five six";
	const noLegacy = { chapters: [], links: [], images: [] };
	const model = buildBookModel(text, null, WordIndex.build(text), noLegacy, wordsPerSection);
	const layout = createPageLayout(new BookRenderer(model, {}), {
		animate,
		turnStyle,
		yieldToBrowser: async () => {},
	});
	const host = document.createElement("div");
	Object.defineProperty(host, "clientWidth", { value: 400 });
	document.body.append(host);
	vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(4000);
	layout.render(host);
	layout.goToWord({ word: 0, offsetPx: 0 });
	const turn = vi.fn();
	layout.onUserNavigate({
		press() {},
		release() {},
		wheel() {},
		key() {},
		scroll() {},
		scrollEnd() {},
		turn,
		relayout() {},
		rested() {},
	});
	return { layout, turn };
}

describe("a page turn's report to the controller", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it("N26: an animated turn reports how long the page slides in, so the settle samples the page turned to", () => {
		const { layout, turn } = pagesOver(true);
		expect(layout.where().pages).toBeGreaterThan(1);
		expect(layout.turn(1)).toBe(true);
		expect(turn).toHaveBeenCalledTimes(1);
		expect(turn.mock.calls[0][0]).toBeGreaterThan(0);
		layout.destroy();
	});

	it("N26: a turn without animation reports no slide", () => {
		const { layout, turn } = pagesOver(false);
		layout.turn(1);
		expect(turn).toHaveBeenCalledWith(0);
		layout.destroy();
	});
});

describe("a page held by the finger (LESE-295)", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});
	const held = () => {
		vi.useFakeTimers();
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
		return pagesOver(true);
	};

	it("turns only on release past a third, reporting one ordinary turn", () => {
		const { layout, turn } = held();
		const drag = layout.beginDrag(1);
		expect(drag).not.toBeNull();
		drag?.move(-200);
		expect(turn, "nothing reported while the finger holds the page").not.toHaveBeenCalled();
		drag?.release(-200, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(turn.mock.calls).toEqual([[0]]);
		expect(layout.where().page).toBe(1);
		layout.destroy();
	});

	it("a short drag slides back to the page it started on and reports nothing", () => {
		const { layout, turn } = held();
		const drag = layout.beginDrag(1);
		drag?.release(-40, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(turn).not.toHaveBeenCalled();
		expect(layout.where().page).toBe(0);
		layout.destroy();
	});

	it("a relayout while the finger holds the page leaves the drag held; its release still turns once", () => {
		const { layout, turn } = held();
		const drag = layout.beginDrag(1);
		drag?.move(-300);
		layout.relayout();
		expect(
			document.querySelector(".lf-pages-shot"),
			"a marker's relayout must not let go of the page",
		).not.toBeNull();
		expect(layout.where().page).toBe(0);
		drag?.release(-300, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(turn.mock.calls).toEqual([[0]]);
		expect(layout.where().page).toBe(1);
		layout.destroy();
	});

	it("the reader closed while the finger holds the page reports nothing, even once the settle would have run", () => {
		const { layout, turn } = held();
		const drag = layout.beginDrag(1);
		drag?.move(-300);
		layout.destroy();
		drag?.release(-300, 0);
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(turn).not.toHaveBeenCalled();
		expect(document.querySelector(".lf-pages-shot")).toBeNull();
	});

	it("no page follows the finger with turns not animated, or back from the first page", () => {
		vi.useFakeTimers();
		const still = pagesOver(false);
		expect(still.layout.beginDrag(1)).toBeNull();
		still.layout.destroy();
		const { layout } = held();
		expect(layout.beginDrag(-1)).toBeNull();
		expect(document.querySelector(".lf-pages-shot")).toBeNull();
		layout.destroy();
	});
});

describe("a held page at a chapter's edge and a turn while one settles (LESE-295)", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});
	/** A book of two chapters, open on the first chapter's last page. */
	const atChapterEnd = () => {
		vi.useFakeTimers();
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
		const book = pagesOver(true, 3);
		while (book.layout.where().section === 0) {
			const { page, pages } = book.layout.where();
			if (page === pages - 1) break;
			book.layout.turn(1);
			vi.advanceTimersByTime(SETTLE_MS);
		}
		book.turn.mockClear();
		return book;
	};
	const shotText = () => document.querySelector(".lf-pages-shot")?.textContent ?? "";

	it("copies the next chapter's first page and stays on this one while held; a release past a third turns into it once", () => {
		const { layout, turn } = atChapterEnd();
		const start = layout.where();
		expect(start.section).toBe(0);
		const drag = layout.beginDrag(1);
		expect(drag).not.toBeNull();
		expect(layout.where()).toEqual(start);
		expect(shotText()).toContain("four");
		drag?.release(-300, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(layout.where()).toMatchObject({ section: 1, page: 0 });
		expect(turn.mock.calls).toEqual([[0]]);
		layout.destroy();
	});

	it("a short release at a chapter's edge stays on its last page, nothing reported", () => {
		const { layout, turn } = atChapterEnd();
		const start = layout.where();
		layout.beginDrag(1)?.release(-40, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(layout.where()).toEqual(start);
		expect(turn).not.toHaveBeenCalled();
		layout.destroy();
	});

	it("back from a chapter's first page copies the last page of the one before", () => {
		const { layout, turn } = atChapterEnd();
		layout.turn(1);
		vi.advanceTimersByTime(SETTLE_MS);
		turn.mockClear();
		const start = layout.where();
		expect(start).toMatchObject({ section: 1, page: 0 });
		const drag = layout.beginDrag(-1);
		expect(layout.where()).toEqual(start);
		expect(shotText()).toContain("three");
		drag?.release(300, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(layout.where().section).toBe(0);
		expect(turn.mock.calls).toEqual([[0]]);
		layout.destroy();
	});

	it("a key turn while a drag settles lands the drag first: two turns reported, none after", () => {
		const { layout, turn } = atChapterEnd();
		layout.beginDrag(1)?.release(-300, 0);
		layout.turn(1);
		expect(layout.where()).toMatchObject({ section: 1, page: 1 });
		expect(turn).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(turn).toHaveBeenCalledTimes(2);
		expect(shotText()).toBe("");
		layout.destroy();
	});

	it("a jump while a drag settles drops it: no report, no copy left", () => {
		const { layout, turn } = atChapterEnd();
		layout.beginDrag(1)?.release(-300, 0);
		layout.goToWord({ word: 0, offsetPx: 0 });
		vi.advanceTimersByTime(SETTLE_MS * 2);
		expect(turn).not.toHaveBeenCalled();
		expect(document.querySelector(".lf-pages-shot")).toBeNull();
		layout.destroy();
	});
});

describe("a tap or key turn in the selected style (LESE-295)", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});
	const open = (turnStyle: "page" | "slide", animate = true) => {
		vi.useFakeTimers();
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
		return pagesOver(animate, undefined, turnStyle);
	};

	it("Page lifts the page off the next one, then reports one turn", () => {
		const { layout, turn } = open("page");
		expect(layout.turn(1)).toBe(true);
		expect(document.querySelector(".lf-pages-shot")).not.toBeNull();
		expect(layout.where().page, "the page shown until the lift lands").toBe(0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(layout.where().page).toBe(1);
		expect(turn.mock.calls).toEqual([[0]]);
		layout.destroy();
	});

	it("quick key presses in Page each land before the next: one report per turn", () => {
		const { layout, turn } = open("page");
		layout.turn(1);
		layout.turn(1);
		layout.turn(-1);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(layout.where().page).toBe(1);
		expect(turn).toHaveBeenCalledTimes(3);
		layout.destroy();
	});

	it("Slide, and Page with turns not animated, keep the plain turn", () => {
		const slide = open("slide");
		slide.layout.turn(1);
		expect(document.querySelector(".lf-pages-shot")).toBeNull();
		expect(slide.layout.where().page).toBe(1);
		slide.layout.destroy();
		const still = open("page", false);
		still.layout.turn(1);
		expect(document.querySelector(".lf-pages-shot")).toBeNull();
		expect(still.turn).toHaveBeenCalledWith(0);
		still.layout.destroy();
	});
});
