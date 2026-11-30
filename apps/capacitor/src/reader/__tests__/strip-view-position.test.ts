import { isOnLastPage } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripGeometry } from "../pages/strip-geometry";
import { createStripHandle } from "../pages/strip-handle";
import { EINK_OVERLAP } from "../pages/strip-step";
import { fakeClock, fakeTimers } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter, Schedule } from "../position/save-writer";
import { wholePages } from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";
import { attachStripView } from "../shell/layout-views/strip";

const VIEWPORT = 800;
const HEIGHTS = [1000, 2000, 500, 300];

function spyWriter() {
	const saves: { word: number; source: string }[] = [];
	const writer: SaveWriter = {
		save: (word, source) => void saves.push({ word, source }),
		flush: () => Promise.resolve(true),
		adopt() {},
		skipped() {},
		lowered: () => false,
		dispose: () => Promise.resolve(),
	};
	return { writer, saves };
}

/**
 * A scroll box of the strip's height with a viewport of 800 px; happy-dom lays nothing out.
 * A smooth scroll gets halfway at once and lands at its end with the next scrollend.
 */
function viewportOf(heights: readonly number[], below = 0) {
	const el = document.createElement("div");
	const total = heights.reduce((sum, h) => sum + h, 0) + below;
	let top = 0;
	Object.defineProperties(el, {
		clientHeight: { get: () => VIEWPORT },
		scrollHeight: { get: () => total },
		scrollTop: {
			get: () => top,
			set: (to: number) => {
				top = Math.max(0, Math.min(to, total - VIEWPORT));
			},
		},
	});
	let smoothTo: number | null = null;
	el.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
		if (typeof options !== "object" || options.top === undefined) return;
		if (options.behavior !== "smooth") el.scrollTop = options.top;
		else {
			smoothTo = options.top;
			el.scrollTop = (el.scrollTop + options.top) / 2;
		}
	}) as HTMLElement["scrollTo"];
	el.addEventListener(
		"scrollend",
		() => {
			if (smoothTo !== null) el.scrollTop = smoothTo;
			smoothTo = null;
		},
		{ capture: true },
	);
	document.body.append(el);
	return el;
}

function open({
	word = 0,
	heights = HEIGHTS,
	isEink = false,
	schedule,
	below = 0,
}: {
	word?: number;
	heights?: number[];
	isEink?: boolean;
	schedule?: Schedule;
	/** The height of a block after the pages. */
	below?: number;
} = {}) {
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const pageCount = heights.length;
	const controller = createPositionController({
		word,
		wordCount: pageCount * 1000,
		writer,
		now: clock.now,
		detectSkims: false,
		schedule,
	});
	const shown = vi.fn();
	const positions = wholePages(pageCount);
	const view = attachStripView(controller, positions, { onShow: (page) => shown(page.position) });
	const viewport = viewportOf(heights, below);
	const geometry = stripGeometry(heights);
	const handle = createStripHandle(
		viewport,
		() => geometry,
		() => isEink,
	);
	view.mount(handle);
	/** The browser's events for a scroll that lands at `top`. */
	const settle = () => {
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
	};
	/** A wheel's scroll: the controller hears input before the scroll, as from a finger or a key. */
	const userScroll = (top: number) => {
		clock.advance(16);
		viewport.dispatchEvent(new Event("wheel"));
		viewport.scrollTop = top;
		settle();
	};
	return { controller, view, viewport, handle, saves, shown, clock, userScroll, settle, positions };
}

afterEach(() => {
	document.body.innerHTML = "";
});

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

/** A strip as PageStrip lays it out again at each zoom, the zoom's scroll its own. */
function openZoomable(word: number, schedule?: Schedule) {
	let heights = HEIGHTS;
	let scale = 1;
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const controller = createPositionController({
		word,
		wordCount: HEIGHTS.length * 1000,
		writer,
		now: clock.now,
		detectSkims: false,
		schedule,
	});
	const view = attachStripView(controller, wholePages(HEIGHTS.length), { onShow: () => {} });
	const viewport = viewportOf(HEIGHTS.map((h) => h * 5));
	const handle = createStripHandle(
		viewport,
		() => stripGeometry(heights),
		() => false,
		() => scale,
	);
	view.mount(handle);
	const settle = () => {
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
	};
	return {
		controller,
		view,
		viewport,
		saves,
		settle,
		zoom: {
			to(zoom: number, top: number) {
				scale = zoom;
				heights = HEIGHTS.map((h) => h * zoom);
				handle.scrollTo(top);
			},
		},
		userScroll(top: number, left = viewport.scrollLeft) {
			clock.advance(16);
			viewport.dispatchEvent(new Event("wheel"));
			viewport.scrollTop = top;
			viewport.scrollLeft = left;
			settle();
		},
	};
}

describe("the scroll strip on the position controller", () => {
	it("C9x: a scroll at rest saves the top's page and permille as a settle, and never browses", () => {
		const { controller, saves, shown, userScroll } = open();
		userScroll(1500);
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
		expect(shown).toHaveBeenLastCalledWith(1250);
		for (let top = 1500; top < 2900; top += 140) userScroll(top);
		expect(controller.browseAnchor()).toBeNull();
		expect(saves.at(-1)).toEqual({ word: 1880, source: "settle" });
	});

	it("C9x: scrolled to the end saves the last page, which finishes the book, though its top is on the page before", () => {
		const { saves, userScroll } = open({ heights: [1000, 2000, 600, 100] });
		userScroll(2900);
		expect(saves).toEqual([{ word: 3000, source: "settle" }]);
		expect(isOnLastPage(3000, 4000)).toBe(true);
		userScroll(2000);
		expect(isOnLastPage(saves.at(-1)?.word ?? 0, 4000)).toBe(false);
	});

	it("C9x: the strip's own scroll, a size landing or a seek, writes nothing", () => {
		const { handle, saves, settle } = open({ word: 1250 });
		handle.scrollTo(1600);
		settle();
		expect(saves).toEqual([]);
	});

	it("C9x: a size landing mid-scroll is the strip's own scroll: the user's scroll still saves its place at rest", () => {
		const { viewport, handle, saves, clock } = open();
		clock.advance(16);
		viewport.dispatchEvent(new Event("wheel"));
		viewport.scrollTop = 1500;
		viewport.dispatchEvent(new Event("scroll"));
		handle.scrollTo(1600);
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(saves).toEqual([{ word: 1300, source: "settle" }]);
	});

	it("N24: Chrome's trailing scroll event at a scroll's rest continues no gesture, so the rest still saves", () => {
		const timers = fakeTimers();
		const { controller, saves, userScroll, viewport } = open({ schedule: timers.schedule });
		userScroll(1500);
		viewport.dispatchEvent(new Event("scroll"));
		timers.fireNext();
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
		expect(controller.inGesture()).toBe(false);

		userScroll(2000);
		timers.fireNext();
		viewport.dispatchEvent(new Event("wheel"));
		viewport.scrollTop = 2100;
		viewport.dispatchEvent(new Event("scroll"));
		expect(controller.inGesture(), "a scroll that moves continues the gesture").toBe(true);
	});

	it("N24: after the strip's own scroll a user move back onto the old rest still counts", () => {
		const timers = fakeTimers();
		const { controller, handle, saves, userScroll, viewport, clock } = open({
			schedule: timers.schedule,
		});
		userScroll(1500);
		timers.fireNext();
		handle.scrollTo(2000);
		viewport.dispatchEvent(new Event("scroll"));
		clock.advance(16);
		viewport.dispatchEvent(new Event("keydown"));
		viewport.scrollTop = 1500;
		viewport.dispatchEvent(new Event("scroll"));
		expect(controller.inGesture()).toBe(true);
		expect(saves).toHaveLength(1);
	});

	it("C9x: on a strip no taller than the screen a turn saves the page turned to, the last one finishing the book", () => {
		const { view, saves, clock } = open({ heights: [300, 300] });
		view.turnTo(1);
		expect(saves).toEqual([{ word: 1000, source: "settle" }]);
		clock.advance(1000);
		view.turnTo(0);
		expect(saves.at(-1)).toEqual({ word: 0, source: "settle" });
	});

	it("C9y: with a block after the pages, a reopen or a turn to the last page stops where the pages end", () => {
		const { view, viewport, saves, userScroll } = open({
			word: 3000,
			heights: [1000, 2000, 600, 100],
			below: 400,
		});
		expect(viewport.scrollTop).toBe(2900);
		userScroll(0);
		view.turnTo(3);
		expect(viewport.scrollTop).toBe(2900);
		expect(saves.at(-1)).toEqual({ word: 3000, source: "settle" });
	});

	it("C9y: opens at the saved page and permille, at any width", () => {
		expect(open({ word: 1250 }).viewport.scrollTop).toBe(1500);
		expect(open({ word: 1250, heights: HEIGHTS.map((h) => h * 2) }).viewport.scrollTop).toBe(3000);
		expect(open({ word: 1250 }).saves).toEqual([]);
	});

	it("C9y: a relayout and a re-mount keep the place and write nothing", () => {
		const { controller, view, viewport, saves } = open({ word: 2400 });
		const top = viewport.scrollTop;
		controller.relayout();
		view.detach();
		const again = open({ word: controller.word() });
		expect(again.viewport.scrollTop).toBe(top);
		expect(saves).toEqual([]);
	});

	it("C9z: Single, Scroll and Single again keep the page and place and write nothing", () => {
		const { controller, view, saves } = open({ word: 1250 });
		view.detach();
		const shown = vi.fn();
		const single = attachPagesView(controller, wholePages(4), {
			onShow: (page) => shown(page.page),
		});
		expect(shown).toHaveBeenLastCalledWith(1);
		single.detach();
		const strip = attachStripView(controller, wholePages(4), { onShow: () => {} });
		const viewport = viewportOf(HEIGHTS);
		strip.mount(
			createStripHandle(
				viewport,
				() => stripGeometry(HEIGHTS),
				() => false,
			),
		);
		expect(viewport.scrollTop).toBe(1500);
		expect(controller.word()).toBe(1250);
		expect(saves).toEqual([]);
	});

	it("C10a: on e-ink a step moves a screen with a tenth kept, at once, and saves at rest", () => {
		const { view, viewport, handle, saves, settle } = open({ isEink: true });
		view.step(1);
		expect(viewport.scrollTo).toHaveBeenCalledWith({
			top: VIEWPORT * (1 - EINK_OVERLAP),
			behavior: "auto",
		});
		expect(handle.lastTop()).toBe(720);
		settle();
		expect(saves).toEqual([{ word: 720, source: "settle" }]);
	});

	it("off e-ink a step scrolls a screen as Page Down does", () => {
		const { view, viewport } = open({ word: 1250 });
		view.step(-1);
		expect(viewport.scrollTo).toHaveBeenCalledWith({
			top: 1500 - (VIEWPORT - 40),
			behavior: "smooth",
		});
	});

	it("LESE-306: steps pressed while a smooth step is under way each move a whole screen, saved once at rest", () => {
		const { view, viewport, saves, settle, userScroll } = open();
		view.step(1);
		view.step(1);
		view.step(1);
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 3 * 760, behavior: "smooth" });
		settle();
		expect(viewport.scrollTop).toBe(3 * 760);
		expect(saves).toEqual([{ word: 1640, source: "settle" }]);
		view.step(1);
		view.step(1);
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 3000, behavior: "smooth" });
		settle();
		userScroll(1000);
		view.step(-1);
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 240, behavior: "smooth" });
	});

	it("a jump by the slider browses without a write; a turn to the first or last page saves it", () => {
		const { controller, view, viewport, saves } = open({ word: 1250 });
		view.jumpTo(3);
		expect(controller.browseAnchor()?.word).toBe(1250);
		expect(viewport.scrollTop).toBe(3000);
		expect(saves).toEqual([]);
		controller.back();
		expect(viewport.scrollTop).toBe(1500);
		view.turnTo(0);
		expect(viewport.scrollTop).toBe(0);
		expect(saves).toEqual([{ word: 0, source: "settle" }]);
	});

	it("C10f: a sideways pan of a zoomed strip, a finger down and up, saves, settles and moves nothing", () => {
		const timers = fakeTimers();
		const { controller, viewport, saves, zoom, settle } = openZoomable(1250, timers.schedule);
		zoom.to(2, 2600);
		settle();
		viewport.dispatchEvent(touch("touchstart", [0], [0]));
		for (const left of [40, 120, 200]) {
			viewport.scrollLeft = left;
			viewport.dispatchEvent(new Event("scroll"));
		}
		viewport.dispatchEvent(touch("touchend", [], [0]));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(controller.isSettling(), "no settle starts").toBe(false);
		while (timers.fireNext() !== undefined);
		expect(viewport.scrollTop).toBe(2600);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(1250);
		expect(controller.inGesture()).toBe(false);
	});

	it("C10f: a pinch in and back out to fit with no vertical scroll puts the kept place on top again and writes nothing", () => {
		const timers = fakeTimers();
		const { controller, view, viewport, saves, zoom } = openZoomable(1250, timers.schedule);
		const fitTop = viewport.scrollTop;
		viewport.dispatchEvent(touch("touchstart", [0, 1], [0, 1]));
		zoom.to(2, 2600);
		viewport.dispatchEvent(new Event("scroll"));
		zoom.to(1, 1700);
		viewport.dispatchEvent(new Event("scroll"));
		view.refit();
		expect(viewport.scrollTop, "the re-aim waits for the fingers").toBe(1700);
		viewport.dispatchEvent(touch("touchend", [], [0, 1]));
		viewport.dispatchEvent(new Event("scrollend"));
		while (timers.fireNext() !== undefined);
		expect(viewport.scrollTop).toBe(fitTop);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(1250);
	});

	it("C10f: Ctrl + wheel zooms and arms no wheel input: a sideways scroll after the zoom's own scroll writes nothing", () => {
		const { viewport, saves, zoom, settle } = openZoomable(1250);
		viewport.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -100 }));
		zoom.to(1.25, 1900);
		settle();
		viewport.scrollLeft = 60;
		settle();
		expect(viewport.scrollTop).toBe(1900);
		expect(saves).toEqual([]);
	});

	it("C10g: zoomed, a vertical scroll, with or without a sideways part, saves the top place at rest", () => {
		const { saves, zoom, userScroll } = openZoomable(0);
		zoom.to(2, 0);
		userScroll(3000, 150);
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
		userScroll(3400);
		expect(saves.at(-1)).toEqual({ word: 1350, source: "settle" });
	});

	it("C10g: a place kept while zoomed comes back to the same spot at fit, over several zoom cycles (LESE-331)", () => {
		const timers = fakeTimers();
		const { controller, view, viewport, zoom } = openZoomable(0, timers.schedule);
		const cycle = (top: number) => {
			zoom.to(2, top);
			view.refit();
			viewport.dispatchEvent(new Event("scroll"));
			viewport.dispatchEvent(new Event("scrollend"));
			viewport.dispatchEvent(new Event("wheel"));
			viewport.scrollTop = top + 7;
			viewport.dispatchEvent(new Event("scroll"));
			viewport.dispatchEvent(new Event("scrollend"));
			while (timers.fireNext() !== undefined);
			const kept = controller.word();
			zoom.to(1, viewport.scrollTop / 2);
			view.refit();
			viewport.dispatchEvent(new Event("scroll"));
			viewport.dispatchEvent(new Event("scrollend"));
			while (timers.fireNext() !== undefined);
			return { kept, fitTop: viewport.scrollTop };
		};
		const first = cycle(3000);
		// Page 1 is 4000 px at zoom 2: 3007 is 3 px past word 1251, which is 1.5 px at fit.
		expect(first.kept).toBe(1251);
		expect(first.fitTop).toBeCloseTo(1503.5, 5);
		for (let i = 0; i < 4; i++) {
			const again = cycle(first.fitTop * 2 - 7);
			expect(again.fitTop, `cycle ${i + 2}`).toBeCloseTo(first.fitTop, 5);
		}
	});

	it("before the strip is laid out, turns and steps do nothing and nothing is written", () => {
		const clock = fakeClock();
		const { writer, saves } = spyWriter();
		const controller = createPositionController({
			word: 1250,
			wordCount: 4000,
			writer,
			now: clock.now,
			detectSkims: false,
		});
		const shown = vi.fn();
		const view = attachStripView(controller, wholePages(4), { onShow: (p) => shown(p.page) });
		expect(shown).toHaveBeenLastCalledWith(1);
		view.step(1);
		view.turnTo(3);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(1250);
	});
});
