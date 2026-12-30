import { isOnLastPage } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripGeometry } from "../pages/strip-geometry";
import { createHeldStrip } from "../pages/strip-hold";
import { EINK_OVERLAP } from "../pages/strip-step";
import type { WordTops } from "../pages/word-top";
import { fakeClock, fakeTimers } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter, Schedule } from "../position/save-writer";
import { BROWSE_STRIP_PX } from "../shell/browse-strip-inset";
import { readsEnd } from "../shell/finish-on-end";
import { linkedPages, type PagePositions, wholePages } from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";
import { attachStripView, LINE_GAP_PX } from "../shell/layout-views/strip";
import { feedSession } from "../shell/session-feed";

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
	wordTops,
}: {
	word?: number;
	heights?: number[];
	isEink?: boolean;
	schedule?: Schedule;
	/** The height of a block after the pages. */
	below?: number;
	wordTops?: WordTops;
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
	const view = attachStripView(controller, positions, {
		onShow: (page) => shown(page.position),
		wordTops,
	});
	const viewport = viewportOf(heights, below);
	const geometry = stripGeometry(heights);
	const handle = createHeldStrip(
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
function openZoomable(
	word: number,
	schedule?: Schedule,
	{ positions, wordCount }: { positions: PagePositions; wordCount: number } = {
		positions: wholePages(HEIGHTS.length),
		wordCount: HEIGHTS.length * 1000,
	},
) {
	let heights = HEIGHTS;
	let scale = 1;
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const controller = createPositionController({
		word,
		wordCount,
		writer,
		now: clock.now,
		detectSkims: false,
		schedule,
	});
	const view = attachStripView(controller, positions, { onShow: () => {} });
	const viewport = viewportOf(HEIGHTS.map((h) => h * 5));
	const handle = createHeldStrip(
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
		handle,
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
	it("C9x: a scroll at rest saves the top's page and permille as a settle, and steps under six pages never browse", () => {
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
			createHeldStrip(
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

	it("LESE-432.5 ac-5: a jump to a spot far down a tall page shows the spot, browsing without a write, also on the page shown", () => {
		const { controller, view, viewport, saves, settle } = open({ word: 1250 });
		view.jumpTo(1, 0.9);
		settle();
		expect(viewport.scrollTop, "the spot at 2800 lies a quarter down the view").toBe(2600);
		expect(controller.browseAnchor()?.word).toBe(1250);
		expect(saves).toEqual([]);
		view.refit();
		expect(viewport.scrollTop, "a relayout keeps it").toBe(2600);
		view.jumpTo(1, 0.95);
		expect(viewport.scrollTop, "a spot already in view moves nothing").toBe(2600);
		controller.back();
		expect(viewport.scrollTop).toBe(1500);
	});

	it("LESE-432.5 ac-5: a spot near the page's top lands at the page's top", () => {
		const { view, viewport } = open({ word: 0 });
		view.jumpTo(1, 0.1);
		expect(viewport.scrollTop).toBe(1000 - BROWSE_STRIP_PX);
	});

	it("I6d: a jump that shows the browse row lands the page's top below it; Read here saves the jump's page and nothing moves after the row goes", () => {
		const { controller, view, viewport, saves, settle } = open({ word: 1250 });
		view.jumpTo(2);
		expect(viewport.scrollTop, "page 3 starts at 3000").toBe(3000 - BROWSE_STRIP_PX);
		expect(controller.kept().word, "the kept place is the jump's page").toBe(2000);
		settle();
		expect(saves).toEqual([]);
		controller.readFromHere();
		expect(saves).toEqual([{ word: 2000, source: "browse" }]);
		view.refit();
		settle();
		expect(viewport.scrollTop, "a relayout after the row went keeps the landing").toBe(
			3000 - BROWSE_STRIP_PX,
		);
		expect(saves, "nothing more is saved").toHaveLength(1);
		view.jumpTo(1);
		expect(viewport.scrollTop, "the next jump browses again, below the row").toBe(
			1000 - BROWSE_STRIP_PX,
		);
		controller.back();
		expect(viewport.scrollTop, "Back shows the saved page where it was read").toBe(
			3000 - BROWSE_STRIP_PX,
		);
	});

	it("LESE-413.8 ac-2: a jump to a word lands at its own line below the browse row, read now or once the page's words are in, and writes nothing", async () => {
		let isRead = false;
		const wordTops: WordTops = {
			topOf: (page, word) => (isRead && page === 1 && word === 1800 ? 0.2 : null),
			load: async () => {
				isRead = true;
			},
		};
		const { controller, view, viewport, saves, settle } = open({ word: 1250, wordTops });
		view.api.goToWord(1800);
		expect(viewport.scrollTop, "the even spread puts word 1800 at 80 % of page 2").toBe(
			1000 + 0.8 * 2000 - LINE_GAP_PX - BROWSE_STRIP_PX,
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(viewport.scrollTop, "the word's own line, 20 % down page 2").toBe(
			1000 + 0.2 * 2000 - LINE_GAP_PX - BROWSE_STRIP_PX,
		);
		settle();
		view.api.goToWord(1250);
		view.api.goToWord(1800);
		expect(viewport.scrollTop, "read already, the next jump lands there at once").toBe(
			1000 + 0.2 * 2000 - LINE_GAP_PX - BROWSE_STRIP_PX,
		);
		settle();
		expect(saves).toEqual([]);
		controller.readFromHere();
		expect(saves).toEqual([{ word: 1800, source: "browse" }]);
	});

	it("LESE-413.8 ac-4: drawing scrolls the strip freely and writes nothing; Done with no scroll keeps the reading place", async () => {
		const { controller, view, viewport, handle, saves, shown, userScroll, settle } = open();
		userScroll(1500);
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
		shown.mockClear();
		handle.hold();
		for (const top of [1900, 2400, 2900]) userScroll(top);
		view.step(1);
		settle();
		expect(saves, "a drawing's scroll is no reading").toHaveLength(1);
		expect(shown, "nor does it show another page").not.toHaveBeenCalled();
		expect(controller.word()).toBe(1250);
		await controller.flush();
		expect(saves).toHaveLength(1);
		userScroll(1500);
		handle.release();
		settle();
		expect(viewport.scrollTop, "where it was read").toBe(1500);
		expect(controller.browseAnchor(), "no browse").toBeNull();
		expect(saves).toHaveLength(1);
		userScroll(1700);
		expect(saves.at(-1), "reading on saves again").toEqual({ word: 1350, source: "settle" });
	});

	it("C12b: Done after drawing scrolled away stays where the user drew, browsing, and saves nothing; Back returns", async () => {
		const { controller, viewport, handle, saves, shown, userScroll, settle } = open();
		userScroll(1500);
		handle.hold();
		for (const top of [1900, 2400, 2700]) userScroll(top);
		handle.release();
		settle();
		expect(viewport.scrollTop, "the view stays where the user drew").toBe(2700);
		expect(shown, "the page drawn on shows").toHaveBeenLastCalledWith(1850);
		expect(controller.browseAnchor()?.word, "browsing, the saved place kept").toBe(1250);
		await controller.flush();
		expect(saves, "the drawn place is not saved").toEqual([{ word: 1250, source: "settle" }]);
		controller.back();
		settle();
		expect(viewport.scrollTop, "Back returns to the saved place").toBe(1500);
		expect(controller.browseAnchor()).toBeNull();
		expect(saves).toHaveLength(1);
	});

	it("C12b: Read here after Done saves the place drawn on", () => {
		const { controller, viewport, handle, saves, userScroll, settle } = open();
		userScroll(1500);
		handle.hold();
		userScroll(2700);
		handle.release();
		settle();
		expect(viewport.scrollTop).toBe(2700);
		controller.readFromHere();
		expect(saves.at(-1)).toEqual({ word: 1850, source: "browse" });
		expect(controller.browseAnchor()).toBeNull();
	});

	it("C12b: drawing that ends on the saved word, or with a voice playing, stays no browse", () => {
		const { controller, viewport, handle, saves, userScroll, settle } = open();
		userScroll(1500);
		handle.hold();
		userScroll(2700);
		userScroll(1500.5);
		handle.release();
		settle();
		expect(viewport.scrollTop, "back on the kept place").toBe(1500);
		expect(controller.browseAnchor()).toBeNull();
		controller.voice(() => {});
		handle.hold();
		userScroll(2700);
		handle.release();
		settle();
		expect(viewport.scrollTop, "the voice holds the place: Done comes back").toBe(1500);
		expect(controller.browseAnchor()).toBeNull();
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
	});

	it("C12b: Done on a page the text does not hold stays there, browsing with the saved word kept", () => {
		const { controller, viewport, handle, saves, userScroll, settle } = openZoomable(
			50,
			undefined,
			{
				positions: linkedPages(
					HEIGHTS.length,
					{ starts: [0, 100, null, 200], status: ["lead", "lead", "unlinked", "lead"] },
					300,
				),
				wordCount: 300,
			},
		);
		expect(viewport.scrollTop).toBe(500);
		handle.hold();
		userScroll(3100);
		handle.release();
		settle();
		expect(viewport.scrollTop, "the figure page stays").toBe(3100);
		expect(controller.browseAnchor()?.word).toBe(50);
		expect(controller.word()).toBe(50);
		controller.back();
		expect(viewport.scrollTop).toBe(500);
		expect(saves).toEqual([]);
	});

	it("LESE-413.8 ac-4: a jump while drawing moves the place Done brings back, and writes nothing", () => {
		const { viewport, handle, saves, view, settle } = open({ word: 1250 });
		handle.hold();
		view.jumpTo(3);
		expect(viewport.scrollTop, "the drawing view stays where it was").toBe(1500);
		handle.release();
		settle();
		expect(viewport.scrollTop, "the jump's page, as far down as the strip goes").toBe(
			3800 - VIEWPORT,
		);
		expect(saves).toEqual([]);
	});

	it("C12b: a jump while drawing, then a scroll, stays where the user drew and keeps the browse's saved place", () => {
		const { controller, view, viewport, handle, saves, userScroll, settle } = open({ word: 1250 });
		handle.hold();
		view.jumpTo(3);
		userScroll(600);
		handle.release();
		settle();
		expect(viewport.scrollTop, "the user's scroll is the last move").toBe(600);
		expect(controller.browseAnchor()?.word).toBe(1250);
		expect(saves).toEqual([]);
	});

	it("LESE-413.11 ac-1: drawing begun while a fling glides stops the glide; Done comes back and writes nothing", async () => {
		const { controller, viewport, handle, saves, clock, userScroll, settle } = open();
		userScroll(1500);
		expect(saves).toEqual([{ word: 1250, source: "settle" }]);
		clock.advance(16);
		viewport.dispatchEvent(touch("touchstart", [0], [0]));
		viewport.scrollTop = 1700;
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(touch("touchend", [], [0]));
		viewport.scrollTop = 1900;
		viewport.dispatchEvent(new Event("scroll"));
		handle.hold();
		await controller.flush();
		expect(saves, "a flush while drawing takes no glide's place").toHaveLength(1);
		expect(controller.inGesture(), "the glide's scroll is over").toBe(false);
		expect(viewport.scrollTo, "the glide stops where it is").toHaveBeenLastCalledWith({
			top: 1900,
		});
		handle.release();
		settle();
		expect(viewport.scrollTop, "Done shows where drawing began").toBe(1900);
		await controller.flush();
		expect(saves, "the glide's place was never read").toHaveLength(1);
		expect(controller.word()).toBe(1250);
		controller.relayout();
		expect(viewport.scrollTop, "a relayout keeps the stopped place in view").toBe(1900);
		userScroll(2100);
		expect(saves.at(-1), "reading on saves again").toEqual({ word: 1550, source: "settle" });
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

	it("C10f: a pinch in and back out to fit keeps the point under the fingers, with no re-aim, save or settle (LESE-344)", () => {
		const timers = fakeTimers();
		const { controller, viewport, saves, zoom } = openZoomable(1250, timers.schedule);
		viewport.dispatchEvent(touch("touchstart", [0, 1], [0, 1]));
		zoom.to(2, 2600);
		viewport.dispatchEvent(new Event("scroll"));
		zoom.to(1, 1700);
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(touch("touchend", [], [0, 1]));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(controller.isSettling(), "no settle starts").toBe(false);
		while (timers.fireNext() !== undefined);
		expect(viewport.scrollTop).toBe(1700);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(1250);
	});

	it("C10f: back at fit from the bar, the keys or a double tap puts the kept place on top again and writes nothing", () => {
		const timers = fakeTimers();
		const { controller, view, viewport, saves, zoom, settle } = openZoomable(1250, timers.schedule);
		const fitTop = viewport.scrollTop;
		zoom.to(2, 2600);
		settle();
		zoom.to(1, 1700);
		view.refit();
		viewport.dispatchEvent(new Event("scroll"));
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

/** A webtoon episode on a phone 390 px wide: 60 segments of 800 × 1280 px, 624 px tall at that width. */
const WEBTOON = Array.from({ length: 60 }, () => 624);
/** A comic of tall pages on the same phone: 20 pages of 9000 px. */
const TALL_PAGES = Array.from({ length: 20 }, () => 9000);

/** A page book's session as the reader opens it, with its sitting fed and its finish rule read off the moves. */
function openComic(fit: readonly number[], { room = 1 } = {}) {
	let heights = fit;
	let scale = 1;
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const last = fit.length - 1;
	const controller = createPositionController({
		word: 0,
		wordCount: fit.length * 1000,
		writer,
		now: clock.now,
		detectSkims: false,
	});
	let finished = false;
	controller.subscribe((word, source) => {
		const browsing = controller.browseAnchor() !== null;
		if (readsEnd(source, browsing, Math.floor(word / 1000) >= last)) finished = true;
	});
	const sitting = {
		markActivity: vi.fn(),
		setReading: vi.fn(),
		rewind: vi.fn(),
		end: vi.fn(),
		discard: vi.fn(),
		backfill: vi.fn(),
	};
	const resumed = vi.fn();
	feedSession(controller, sitting, resumed);
	const view = attachStripView(controller, wholePages(fit.length), { onShow: () => {} });
	const viewport = viewportOf(fit.map((h) => h * room));
	const handle = createHeldStrip(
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
		sitting,
		resumed,
		clock,
		isFinished: () => finished,
		/** The user's scroll to `top`, `afterMs` after the last input. */
		scrollTo(top: number, afterMs = 16) {
			clock.advance(afterMs);
			viewport.dispatchEvent(new Event("wheel"));
			viewport.scrollTop = top;
			settle();
		},
		zoom(to: number, top: number) {
			scale = to;
			heights = fit.map((h) => h * to);
			handle.scrollTo(top);
			settle();
		},
		/** Page sizes landing late, as a streamed comic's do: the strip keeps the place with its own scroll. */
		land(real: readonly number[]) {
			heights = real;
			view.refit();
			settle();
		},
		maxTop: () => fit.reduce((sum, h) => sum + h, 0) - VIEWPORT,
		/** `screens` screens at one in 5 s: a chain's first step counts as fast, so only from the second is the anchor where reading stopped. */
		readOn(screens: number) {
			for (let i = 0; i < screens; i++) this.scrollTo(viewport.scrollTop + VIEWPORT, 5000);
		},
	};
}

describe("C9x: a strip moved faster than reading browses, as text does (LESE-334)", () => {
	it("C9x: a fling to the end and a close leave the place, the sitting and the finish where reading stopped", async () => {
		const comic = openComic(WEBTOON);
		comic.readOn(3);
		const read = [...comic.saves];
		expect(read.at(-1)).toEqual({ word: 3846, source: "settle" });
		comic.scrollTo(comic.maxTop());
		expect(comic.controller.browseAnchor()?.word).toBe(3846);
		expect(comic.sitting.rewind).toHaveBeenCalledWith(3846);
		expect(comic.sitting.setReading).toHaveBeenLastCalledWith(false);
		await comic.controller.flush();
		expect(comic.saves).toEqual(read);
		expect(comic.controller.word()).toBe(3846);
		expect(comic.isFinished(), "a fling onto the last page is no finish").toBe(false);
	});

	it("LESE-350: Home and End that browse land the page's top below the browse row, as a jump does", () => {
		const comic = openComic(WEBTOON);
		comic.readOn(3);
		comic.view.turnTo(59);
		expect(comic.controller.browseAnchor()?.word, "End crosses many screens: it browses").toBe(
			3846,
		);
		expect(comic.viewport.scrollTop).toBe(Math.min(comic.maxTop(), 59 * 624 - BROWSE_STRIP_PX));
		comic.view.turnTo(0);
		expect(comic.controller.browseAnchor()?.word).toBe(3846);
		expect(comic.viewport.scrollTop, "page 1 starts at 0: the top can go no higher").toBe(0);
		comic.view.turnTo(30);
		expect(comic.viewport.scrollTop).toBe(30 * 624 - BROWSE_STRIP_PX);
	});

	it("C9x: a long look before a fling buys no reading pace: the fling still browses", async () => {
		const comic = openComic(WEBTOON);
		for (let top = 800; top <= 45 * 624; top += 800) comic.scrollTo(top, 5000);
		const read = [...comic.saves];
		const place = comic.controller.word();
		expect(Math.floor(place / 1000)).toBe(44);
		// A rest counts for 2.5 s at most, 2.5 screens at reading pace; the fling crosses ~12.
		comic.scrollTo(comic.maxTop(), 40_000);
		expect(comic.controller.browseAnchor()?.word).toBe(place);
		await comic.controller.flush();
		expect(comic.saves).toEqual(read);
		expect(comic.isFinished()).toBe(false);
	});

	it("C9x: reading on at the flung-to spot makes it the place again, and reading on to the last page finishes the book", () => {
		const comic = openComic(WEBTOON);
		comic.readOn(3);
		comic.scrollTo(30 * 624);
		expect(comic.controller.browseAnchor()?.word).toBe(3846);
		for (let step = 1; step <= 6 && comic.controller.browseAnchor(); step++)
			comic.scrollTo(30 * 624 + step * 800, 20_000);
		expect(comic.controller.browseAnchor()).toBeNull();
		const place = comic.controller.word();
		expect(comic.saves.at(-1)).toEqual({ word: place, source: "browse" });
		expect(comic.sitting.backfill).toHaveBeenCalledWith({
			from: 30_000,
			to: place,
			activeMs: 60_000,
		});
		expect(comic.resumed).toHaveBeenCalledWith(place, expect.any(Function));
		for (let top = 33 * 624; top < comic.maxTop(); top += 800) comic.scrollTo(top, 5000);
		comic.scrollTo(comic.maxTop(), 5000);
		expect(comic.saves.at(-1)).toEqual({ word: 59_000, source: "settle" });
		expect(comic.isFinished()).toBe(true);
	});

	it.each([
		["a slow webtoon reader, a screen in 5 s", WEBTOON, 5000],
		["a fast webtoon reader, a screen in 4 s", WEBTOON, 4000],
		["tall pages, a screen in 2 s", TALL_PAGES, 2000],
	])("C9x: %s saves every rest as a settle and finishes the book", (_name, heights, everyMs) => {
		const comic = openComic(heights);
		for (let top = 800; top < comic.maxTop(); top += 800) comic.scrollTo(top, everyMs);
		comic.scrollTo(comic.maxTop(), everyMs);
		expect(comic.controller.browseAnchor()).toBeNull();
		expect(comic.saves.every((save) => save.source === "settle")).toBe(true);
		expect(Math.floor((comic.saves.at(-1)?.word ?? 0) / 1000)).toBe(heights.length - 1);
		expect(comic.isFinished()).toBe(true);
	});

	it("C9x: a webtoon cut into short slices, read a screen in 4 s, crosses five pages a screen and still saves every rest (LESE-339)", () => {
		const comic = openComic(Array.from({ length: 200 }, () => 160));
		for (let top = 800; top < comic.maxTop(); top += 800) comic.scrollTo(top, 4000);
		comic.scrollTo(comic.maxTop(), 4000);
		expect(comic.controller.browseAnchor()).toBeNull();
		expect(comic.saves.every((save) => save.source === "settle")).toBe(true);
		expect(comic.sitting.rewind, "the sitting keeps its time").not.toHaveBeenCalled();
		expect(comic.sitting.setReading).not.toHaveBeenCalledWith(false);
		expect(comic.isFinished()).toBe(true);
	});

	it("C9x: a fling over six screens of short slices browses, though over four it would not (LESE-339)", () => {
		const slices = Array.from({ length: 200 }, () => 160);
		const near = openComic(slices);
		near.scrollTo(4 * 800);
		expect(near.controller.browseAnchor()).toBeNull();
		const far = openComic(slices);
		far.scrollTo(6 * 800);
		expect(far.controller.browseAnchor()?.word).toBe(0);
	});

	it("C9x: medium flings of two screens every 5.6 s through a short comic to its end browse: no save, no sitting, no finish (LESE-342)", async () => {
		// Device check 7: 14 pages of 800 × 1200 at 412 px, flung down and up, each fling ~1.9 screens.
		const comic = openComic(Array.from({ length: 14 }, () => 618));
		const fling = 1.9 * VIEWPORT;
		for (const by of [1, 1, 1, -1, 1, 1, -1, 1, 1, -1, 1, 1]) {
			const top = Math.min(comic.maxTop(), Math.max(0, comic.viewport.scrollTop + by * fling));
			comic.scrollTo(top, 5600);
		}
		expect(comic.viewport.scrollTop).toBe(comic.maxTop());
		expect(comic.controller.browseAnchor()?.word).toBe(0);
		expect(comic.sitting.rewind).toHaveBeenCalledWith(0);
		expect(comic.sitting.backfill).not.toHaveBeenCalled();
		await comic.controller.flush();
		// The first two flings save before the third shows the pace; the browse puts the place back.
		expect(comic.saves.at(-1)).toEqual({ word: 0, source: "browse" });
		expect(comic.controller.word()).toBe(0);
		expect(comic.isFinished(), "flinging to the end is no finish").toBe(false);
	});

	it("C9x: a reader stepping just under the step cap after long looks never browses (LESE-342)", () => {
		const comic = openComic(Array.from({ length: 14 }, () => 618));
		for (let step = 0; step < 6; step++)
			comic.scrollTo(comic.viewport.scrollTop + 1.2 * VIEWPORT, 8000);
		expect(comic.controller.browseAnchor()).toBeNull();
		expect(comic.saves.map((save) => save.source)).toEqual(Array(6).fill("settle"));
	});

	it("C9x: zoomed in, a fast drag counts the screens it crossed at fit, not the zoomed pixels", () => {
		const comic = openComic(WEBTOON, { room: 3 });
		comic.zoom(3, 0);
		// 7200 px at zoom 3 is 3 screens at fit; unzoomed the same drag would cross 9.
		comic.scrollTo(7200);
		expect(comic.controller.browseAnchor()).toBeNull();
		expect(comic.saves).toEqual([{ word: 3846, source: "settle" }]);
	});

	it("C9x: page sizes landing late move no place, so the next step at reading pace saves", () => {
		const estimated = WEBTOON.map(() => 9000);
		const comic = openComic(estimated);
		comic.scrollTo(4000, 5000);
		expect(comic.saves).toEqual([{ word: 444, source: "settle" }]);
		comic.land(WEBTOON);
		expect(comic.controller.word()).toBe(444);
		expect(comic.saves).toHaveLength(1);
		comic.scrollTo(comic.viewport.scrollTop + 800, 5000);
		expect(comic.controller.browseAnchor()).toBeNull();
		expect(comic.saves.at(-1)?.source).toBe("settle");
	});

	it("C9k: in the paged view 40 rapid taps each save their page as a settle and never browse", () => {
		const clock = fakeClock();
		const { writer, saves } = spyWriter();
		const controller = createPositionController({
			word: 0,
			wordCount: 40_000,
			writer,
			now: clock.now,
			detectSkims: false,
		});
		const view = attachPagesView(controller, wholePages(40), { onShow: () => {} });
		for (let page = 1; page < 40; page++) {
			clock.advance(100);
			view.turnTo(page);
		}
		expect(controller.browseAnchor()).toBeNull();
		expect(saves).toHaveLength(39);
		expect(saves.every((save) => save.source === "settle")).toBe(true);
		expect(saves.at(-1)?.word).toBe(39_000);
	});
});

describe("a text PDF's strip zoomed, its places on the book's words (LESE-354)", () => {
	/** A hundred words a page: word 125 sits where a page book's 1250 does, a quarter down page 1. */
	const textPdf = {
		positions: linkedPages(
			HEIGHTS.length,
			{ starts: [0, 100, 200, 300], status: ["lead", "lead", "lead", "lead"] },
			400,
		),
		wordCount: 400,
	};

	it("a pinch in and back out to fit keeps the point under the fingers, with no save or settle", () => {
		const timers = fakeTimers();
		const { controller, viewport, saves, zoom } = openZoomable(125, timers.schedule, textPdf);
		expect(viewport.scrollTop).toBe(1500);
		viewport.dispatchEvent(touch("touchstart", [0, 1], [0, 1]));
		zoom.to(2, 2600);
		viewport.dispatchEvent(new Event("scroll"));
		zoom.to(1, 1700);
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(touch("touchend", [], [0, 1]));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(controller.isSettling()).toBe(false);
		while (timers.fireNext() !== undefined);
		expect(viewport.scrollTop).toBe(1700);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(125);
	});

	it("back at fit from the bar snaps the kept word on top again and writes nothing", () => {
		const timers = fakeTimers();
		const { controller, view, viewport, saves, zoom, settle } = openZoomable(
			125,
			timers.schedule,
			textPdf,
		);
		zoom.to(2, 2600);
		settle();
		zoom.to(1, 1700);
		view.refit();
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
		while (timers.fireNext() !== undefined);
		expect(viewport.scrollTop).toBe(1500);
		expect(saves).toEqual([]);
		expect(controller.word()).toBe(125);
	});

	it("zoomed, a vertical scroll saves the word at the top's place at rest", () => {
		const { saves, zoom, userScroll } = openZoomable(0, undefined, textPdf);
		zoom.to(2, 0);
		userScroll(3000, 150);
		expect(saves).toEqual([{ word: 125, source: "settle" }]);
	});
});
