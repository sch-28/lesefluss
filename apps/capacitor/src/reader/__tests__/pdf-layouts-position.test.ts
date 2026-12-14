import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageMap } from "@/services/page-maps/build";
import type { PageAnchor } from "@/services/reader-view";
import { planSpreads, spreadPlan } from "../pages/layout/spread-plan";
import { stripGeometry } from "../pages/strip-geometry";
import { createStripHandle } from "../pages/strip-handle";
import { fakeClock } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { BROWSE_STRIP_PX } from "../shell/browse-strip-inset";
import {
	linkedPages,
	type PagesViewOptions,
	type ShownPage,
} from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";
import { attachStripView } from "../shell/layout-views/strip";

/** Six pages of 100 words, each 1000 px tall in the strip; page 3 is a figure the text does not hold. */
const MAP: PageMap = {
	starts: [0, 100, 200, null, 300, 400],
	status: ["lead", "lead", "lead", "unlinked", "lead", "lead"],
};
const WORDS = 500;
const HEIGHTS = [1000, 1000, 1000, 1000, 1000, 1000];
const VIEWPORT = 800;
const positions = () => linkedPages(MAP.starts.length, MAP, WORDS);

function controllerAt(word: number) {
	const clock = fakeClock();
	const saves: { word: number; source: string }[] = [];
	const writer: SaveWriter = {
		save: (saved, source) => void saves.push({ word: saved, source }),
		flush: () => Promise.resolve(true),
		adopt() {},
		skipped() {},
		lowered: () => false,
		dispose: () => Promise.resolve(),
	};
	const controller = createPositionController({
		word,
		wordCount: WORDS,
		writer,
		now: clock.now,
		detectSkims: false,
	});
	return { controller, saves, clock };
}

/** A scroll box as tall as the strip; happy-dom lays nothing out. */
function viewportOf() {
	const el = document.createElement("div");
	const total = HEIGHTS.reduce((sum, h) => sum + h, 0);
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
	el.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
		if (typeof options === "object" && options.top !== undefined) el.scrollTop = options.top;
	}) as HTMLElement["scrollTo"];
	document.body.append(el);
	return el;
}

function openStrip(
	at: ReturnType<typeof controllerAt>,
	keeping: Omit<PagesViewOptions, "onShow" | "pastEnd"> = {},
) {
	const shown = vi.fn<(page: ShownPage) => void>();
	const view = attachStripView(at.controller, positions(), { onShow: shown, ...keeping });
	const viewport = viewportOf();
	const geometry = stripGeometry(HEIGHTS);
	view.mount(
		createStripHandle(
			viewport,
			() => geometry,
			() => false,
		),
	);
	const userScroll = (top: number) => {
		at.clock.advance(16);
		viewport.dispatchEvent(new Event("wheel"));
		viewport.scrollTop = top;
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
	};
	return { view, viewport, shown, userScroll, last: () => shown.mock.lastCall?.[0] };
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("a text PDF's pages in Scroll, on the book's words (LESE-352)", () => {
	it("opens at the saved word's place on its page, marks that word and writes nothing", () => {
		const at = controllerAt(250);
		const { viewport, last } = openStrip(at);
		expect(viewport.scrollTop, "word 250 is halfway down page 2").toBe(2500);
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(at.saves).toEqual([]);
	});

	it("a rest at a page's top saves the word it starts with, as a turn in Single does", () => {
		const single = controllerAt(200);
		attachPagesView(single.controller, positions(), { onShow: () => {} }).turnTo(4);
		const scroll = controllerAt(200);
		openStrip(scroll).userScroll(4000);
		expect(single.saves).toEqual([{ word: 300, source: "settle" }]);
		expect(scroll.saves).toEqual(single.saves);
	});

	it("a rest inside a page saves the word that far through the page's words", () => {
		const at = controllerAt(0);
		const { userScroll, last } = openStrip(at);
		userScroll(1250);
		expect(at.saves).toEqual([{ word: 125, source: "settle" }]);
		expect(last()?.page).toBe(1);
	});

	it("a rest on an unlinked page shows it and saves nothing: the saved word stays", () => {
		const at = controllerAt(250);
		const { userScroll, last } = openStrip(at);
		userScroll(3100);
		expect(last()).toEqual({ page: 3, position: 250, isLinked: false, kept: null });
		expect(at.saves).toEqual([]);
		expect(at.controller.kept().word).toBe(250);
	});

	it("Single, Scroll and Single again keep the page and word and write nothing", () => {
		const at = controllerAt(250);
		const shown = vi.fn<(page: ShownPage) => void>();
		attachPagesView(at.controller, positions(), { onShow: shown }).detach();
		expect(shown.mock.lastCall?.[0].page).toBe(2);
		const strip = openStrip(at);
		expect(strip.last()?.page).toBe(2);
		strip.view.detach();
		attachPagesView(at.controller, positions(), { onShow: shown });
		expect(shown.mock.lastCall?.[0]).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(at.controller.word()).toBe(250);
		expect(at.saves).toEqual([]);
	});

	it("Single on a figure page, then Scroll, opens on that figure page; nothing is saved", () => {
		const at = controllerAt(250);
		let anchor: PageAnchor | null = null;
		const onLocal = (next: PageAnchor | null) => {
			anchor = next;
		};
		const single = attachPagesView(at.controller, positions(), { onShow: () => {}, onLocal });
		single.turnTo(3);
		expect(anchor).toEqual({ page: 3, word: 250 });
		single.detach();
		const { viewport, last } = openStrip(at, { onLocal, resumeAt: anchor });
		expect(viewport.scrollTop).toBe(3000);
		expect(last()).toEqual({ page: 3, position: 250, isLinked: false, kept: null });
		expect(at.saves).toEqual([]);
	});

	it("a rest on a figure page in Scroll is kept, so Single opens on it; a rest on text clears it", () => {
		const at = controllerAt(250);
		let anchor: PageAnchor | null = null;
		const onLocal = (next: PageAnchor | null) => {
			anchor = next;
		};
		const strip = openStrip(at, { onLocal });
		strip.userScroll(3100);
		expect(anchor).toEqual({ page: 3, word: 250 });
		strip.view.detach();
		const shown = vi.fn<(page: ShownPage) => void>();
		attachPagesView(at.controller, positions(), { onShow: shown, onLocal, resumeAt: anchor });
		expect(shown.mock.lastCall?.[0]).toMatchObject({ page: 3, isLinked: false });
		expect(at.saves).toEqual([]);

		const again = openStrip(at, { onLocal });
		again.userScroll(4000);
		expect(anchor).toBeNull();
		expect(at.saves).toEqual([{ word: 300, source: "settle" }]);
	});

	it("from a kept figure page, Back after a browse that rested on text returns to that figure page (LESE-354)", () => {
		const at = controllerAt(250);
		let anchor: PageAnchor | null = { page: 3, word: 250 };
		const onLocal = (next: PageAnchor | null) => {
			anchor = next;
		};
		const { view, viewport, userScroll, last } = openStrip(at, { onLocal, resumeAt: anchor });
		view.jumpTo(5);
		expect(at.controller.browseAnchor()?.word).toBe(250);
		userScroll(4000);
		expect(anchor, "browsing keeps the figure page kept").toEqual({ page: 3, word: 250 });
		at.controller.back();
		expect(viewport.scrollTop).toBe(3000);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(at.saves).toEqual([]);
	});

	it("a browse that rests on a figure page keeps nothing; Read here there keeps that page (LESE-354)", () => {
		const at = controllerAt(50);
		let anchor: PageAnchor | null = null;
		const onLocal = (next: PageAnchor | null) => {
			anchor = next;
		};
		const { view, userScroll } = openStrip(at, { onLocal });
		view.jumpTo(4);
		userScroll(3100);
		expect(anchor).toBeNull();
		at.controller.readFromHere();
		expect(anchor).toEqual({ page: 3, word: at.controller.kept().word });
	});

	it("a page jump browses and lands the page's top below the browse row; Read here saves its first word", () => {
		const at = controllerAt(50);
		const { view, viewport } = openStrip(at);
		view.jumpTo(4);
		expect(viewport.scrollTop).toBe(4000 - BROWSE_STRIP_PX);
		expect(at.controller.browseAnchor()?.word).toBe(50);
		expect(at.saves).toEqual([]);
		at.controller.readFromHere();
		expect(at.saves).toEqual([{ word: 300, source: "browse" }]);
	});

	it("a jump onto an unlinked page browses there, keeping neither a word nor the page; Back returns", () => {
		const at = controllerAt(50);
		const onLocal = vi.fn();
		const { view, viewport, last } = openStrip(at, { onLocal });
		view.jumpTo(3);
		expect(viewport.scrollTop).toBe(3000);
		expect(last()).toEqual({ page: 3, position: 50, isLinked: false, kept: null });
		expect(at.controller.browseAnchor()?.word, "a search hit or highlight jump is a browse").toBe(
			50,
		);
		viewport.dispatchEvent(new Event("scroll"));
		viewport.dispatchEvent(new Event("scrollend"));
		expect(at.saves).toEqual([]);
		expect(onLocal).not.toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
		at.controller.back();
		expect(viewport.scrollTop).toBe(500);
		expect(at.saves).toEqual([]);
	});
});

describe("a text PDF's pages in Double (LESE-352)", () => {
	const plan = spreadPlan(
		planSpreads({
			pageCount: MAP.starts.length,
			coverAlone: true,
			offset: false,
			direction: "ltr",
			isWide: () => false,
		}),
	);

	it("a turn by a spread saves the first word of the spread's first page, as Single saves that page's", () => {
		const at = controllerAt(0);
		const shown = vi.fn<(page: ShownPage) => void>();
		const view = attachPagesView(at.controller, positions(), { onShow: shown });
		view.setSpreads(plan);
		view.step(1);
		expect(shown.mock.lastCall?.[0].page).toBe(1);
		expect(at.saves).toEqual([{ word: 100, source: "settle" }]);
		view.step(1);
		expect(shown.mock.lastCall?.[0]).toMatchObject({ page: 3, isLinked: false });
		expect(at.saves, "the spread opens on the figure page: nothing new is saved").toHaveLength(1);
		view.step(1);
		expect(at.saves.at(-1)).toEqual({ word: 400, source: "settle" });
	});
});
