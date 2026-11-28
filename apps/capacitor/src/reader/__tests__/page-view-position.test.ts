// @vitest-environment node
import { isFinished } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import { planSpreads, spreadPlan } from "../pages/layout/spread-plan";
import { fakeClock } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { wholePages } from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";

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

function open({ word = 2500, pageCount = 10, detectSkims = false } = {}) {
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const controller = createPositionController({
		word,
		wordCount: pageCount * 1000,
		writer,
		now: clock.now,
		detectSkims,
	});
	const shown = vi.fn();
	const view = attachPagesView(controller, wholePages(pageCount), {
		onShow: (page) => shown(page.position),
	});
	return { controller, view, saves, shown, clock };
}

describe("the page view on the position controller", () => {
	it("opens on the kept page and writes nothing", () => {
		const { saves, shown } = open({ word: 2500 });
		expect(shown).toHaveBeenLastCalledWith(2500);
		expect(saves).toEqual([]);
	});

	it("a relayout, a re-attach and a Back outside browse write nothing", () => {
		const { controller, saves } = open();
		controller.relayout();
		controller.back();
		const again = attachPagesView(controller, wholePages(10), { onShow: () => {} });
		again.detach();
		expect(saves).toEqual([]);
	});

	it("a user turn saves the new page's start as a settle", () => {
		const { view, saves, shown } = open({ word: 2500 });
		view.step(1);
		expect(shown).toHaveBeenLastCalledWith(3000);
		expect(saves).toEqual([{ word: 3000, source: "settle" }]);
		view.turnTo(0);
		expect(saves.at(-1)).toEqual({ word: 0, source: "settle" });
	});

	it("a turn past either end does nothing", () => {
		const { view, saves } = open({ word: 0, pageCount: 2 });
		view.step(-1);
		view.turnTo(1);
		view.step(1);
		expect(saves).toEqual([{ word: 1000, source: "settle" }]);
	});

	it("a jump browses there without saving, and Back returns to the kept page", () => {
		const { controller, view, saves, shown } = open({ word: 2500 });
		view.api.goToWord(7000);
		expect(shown).toHaveBeenLastCalledWith(7000);
		expect(controller.browseAnchor()?.word).toBe(2500);
		expect(saves).toEqual([]);
		controller.back();
		expect(shown).toHaveBeenLastCalledWith(2500);
		expect(saves).toEqual([]);
	});

	it("fast page turns never read as a skim, so they never start browse", () => {
		const { controller, view, clock } = open({ word: 0, pageCount: 200 });
		for (let i = 0; i < 40; i++) {
			clock.advance(150);
			view.step(1);
		}
		expect(controller.browseAnchor()).toBeNull();
		expect(controller.word()).toBe(40_000);
	});

	it("C9k: a page book's turns save each page at any pace, and its last page finishes it", () => {
		const pageCount = 4;
		const { controller, view, saves, clock } = open({ word: 0, pageCount });
		for (const gap of [20_000, 150, 60_000]) {
			clock.advance(gap);
			view.step(1);
		}
		expect(controller.browseAnchor()).toBeNull();
		expect(saves).toEqual([1000, 2000, 3000].map((word) => ({ word, source: "settle" })));
		const book = { wordCount: pageCount * 1000, positionUnit: "page" as const };
		expect(isFinished({ ...book, wordPosition: saves[1].word })).toBe(false);
		expect(isFinished({ ...book, wordPosition: saves[2].word })).toBe(true);
	});

	it("turns cue the progress bar away", () => {
		const { view } = open();
		const cue = vi.fn();
		view.onBarCue(cue);
		view.step(1);
		expect(cue).toHaveBeenCalledWith("hide");
	});
});

describe("double page on the position controller", () => {
	const spreads = (pageCount: number, offset = false) =>
		spreadPlan(
			planSpreads({
				pageCount,
				coverAlone: true,
				offset,
				direction: "ltr",
				isWide: () => false,
			}),
		);

	it("C10d: a turn saves the next spread's first page, the last spread its last page, which finishes the book", () => {
		const { view, saves } = open({ word: 0, pageCount: 6 });
		view.setSpreads(spreads(6));
		view.step(1);
		view.step(1);
		expect(saves.map((save) => save.word)).toEqual([1000, 3000]);
		view.step(1);
		expect(saves.at(-1)).toEqual({ word: 5000, source: "settle" });
		expect(isFinished({ wordPosition: 5000, wordCount: 6000, positionUnit: "page" })).toBe(true);
		view.step(-1);
		expect(saves.at(-1)?.word).toBe(3000);
	});

	it("C10d: forward from a jump onto the last spread's first page reaches its last page", () => {
		const { view, saves } = open({ word: 0, pageCount: 7 });
		view.setSpreads(spreads(7));
		view.turnTo(5);
		view.step(1);
		expect(saves.map((save) => save.word)).toEqual([5000, 6000]);
		view.step(1);
		expect(saves).toHaveLength(2);
	});

	it("C10e: turning double page on or off or changing Offset keeps the page and saves nothing", () => {
		const { view, saves, shown } = open({ word: 2500, pageCount: 8 });
		view.setSpreads(spreads(8));
		view.setSpreads(spreads(8, true));
		view.setSpreads(null);
		view.setSpreads(spreads(8));
		expect(saves).toEqual([]);
		expect(shown).toHaveBeenLastCalledWith(2500);
		view.step(1);
		expect(saves).toEqual([{ word: 3000, source: "settle" }]);
	});
});
