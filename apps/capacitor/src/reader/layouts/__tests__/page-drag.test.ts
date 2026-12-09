import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS } from "@/pages/reader/drag-turn";
import { createPageDrags } from "../page-drag";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
});

/** A clip that shows "page N" for the page it is on, so the copy can be told apart. */
function setup(style: "page" | "slide" = "page", lastPage = 5) {
	const view = document.createElement("div");
	const clip = document.createElement("div");
	view.append(clip);
	document.body.append(view);
	Object.defineProperty(view, "clientWidth", { value: 300 });
	let page = 0;
	clip.textContent = "page 0";
	const turns: [number, boolean][] = [];
	const turn = vi.fn((direction: 1 | -1, quiet: boolean) => {
		turns.push([direction, quiet]);
		const to = page + direction;
		if (to < 0 || to > lastPage) return false;
		page = to;
		clip.textContent = `page ${page}`;
		return true;
	});
	const report = vi.fn();
	const drags = createPageDrags(view, clip, style, turn, report);
	const shot = () => view.querySelector<HTMLElement>(".lf-pages-shot");
	return { view, clip, turns, report, drags, shot, page: () => page };
}

describe("page drag (text page layout)", () => {
	it("drags the page itself over a copy of the next; a release past a third turns it and reports once", () => {
		const { clip, report, drags, shot, view, page } = setup();
		const drag = drags.begin(1, 1);
		expect(page(), "the page held stays the page shown").toBe(0);
		expect(clip.textContent).toBe("page 0");
		expect(shot()?.textContent).toBe("page 1");
		expect(shot()?.getAttribute("aria-hidden")).toBe("true");
		drag?.move(-150);
		expect(clip.style.transform).toBe("translateX(-150px)");
		expect(shot()?.style.transform).toBe("translateX(0px)");
		expect(clip.hasAttribute("data-top")).toBe(true);
		drag?.release(-150, 0);
		expect(report).not.toHaveBeenCalled();
		vi.advanceTimersByTime(SETTLE_MS);
		expect(report).toHaveBeenCalledOnce();
		expect(page()).toBe(1);
		expect(shot()).toBeNull();
		expect(clip.style.transform).toBe("");
		expect(view.dataset.dragging).toBeUndefined();
	});

	it("a short release slides back with the page never turned and nothing reported", () => {
		const { report, drags, shot, page } = setup();
		const drag = drags.begin(1, 1);
		drag?.move(-40);
		drag?.release(-40, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(page()).toBe(0);
		expect(report).not.toHaveBeenCalled();
		expect(shot()).toBeNull();
	});

	it("page style back lays a copy of the previous page over the page held", () => {
		const { clip, drags, shot } = setup();
		drags.begin(1, 1)?.release(-300, 0);
		vi.advanceTimersByTime(SETTLE_MS);
		drags.begin(-1, -1)?.move(100);
		expect(shot()?.textContent).toBe("page 0");
		expect(clip.style.transform).toBe("translateX(0px)");
		expect(shot()?.style.transform).toBe("translateX(-200px)");
		expect(shot()?.style.zIndex).toBe("2");
		expect(shot()?.hasAttribute("data-top")).toBe(true);
	});

	it("slide moves both pages together, with no edge drawn", () => {
		const { clip, drags, shot } = setup("slide");
		drags.begin(1, 1)?.move(-100);
		expect(clip.style.transform).toBe("translateX(-100px)");
		expect(shot()?.style.transform).toBe("translateX(200px)");
		expect(clip.hasAttribute("data-top")).toBe(false);
	});

	it("a new drag lands the one still settling first; none at the book's end; drop leaves the page as it is", () => {
		const { report, drags, shot, page } = setup();
		drags.begin(1, 1)?.release(-200, 0);
		expect(drags.begin(1, 1)).not.toBeNull();
		expect(
			report,
			"the first turn landed before the second drag took the page",
		).toHaveBeenCalledOnce();
		expect(page()).toBe(1);
		drags.drop();
		vi.advanceTimersByTime(SETTLE_MS);
		expect(shot()).toBeNull();
		expect(page()).toBe(1);
		expect(report).toHaveBeenCalledOnce();
		const atEnd = setup("page", 0);
		expect(atEnd.drags.begin(1, 1)).toBeNull();
		expect(atEnd.shot()).toBeNull();
	});

	it("a relayout lands a held page where it was, and a settling turn as turned", () => {
		const held = setup();
		held.drags.begin(1, 1)?.move(-200);
		held.drags.settle();
		expect(held.page()).toBe(0);
		expect(held.report).not.toHaveBeenCalled();
		const settling = setup();
		settling.drags.begin(1, 1)?.release(-200, 0);
		settling.drags.settle();
		expect(settling.report).toHaveBeenCalledOnce();
		expect(settling.page()).toBe(1);
		vi.advanceTimersByTime(SETTLE_MS);
		expect(settling.report).toHaveBeenCalledOnce();
	});
});
