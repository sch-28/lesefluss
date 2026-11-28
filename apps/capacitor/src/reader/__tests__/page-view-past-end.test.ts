// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { planSpreads, spreadPlan } from "../pages/layout/spread-plan";
import { fakeClock } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { wholePages } from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";

function open({ word = 0, pageCount = 3, isOffered = true } = {}) {
	const saves: number[] = [];
	const writer: SaveWriter = {
		save: (w) => void saves.push(w),
		flush: () => Promise.resolve(true),
		adopt() {},
		skipped() {},
		lowered: () => false,
		dispose: () => Promise.resolve(),
	};
	const controller = createPositionController({
		word,
		wordCount: pageCount * 1000,
		writer,
		now: fakeClock().now,
	});
	const pastEnd = vi.fn();
	const shown: number[] = [];
	const view = attachPagesView(controller, wholePages(pageCount), {
		onShow: (page) => void shown.push(page.page),
		pastEnd: { isOffered: () => isOffered, onChange: pastEnd },
	});
	return { controller, view, saves, pastEnd, shown };
}

describe("the page after a page book's last page", () => {
	it("opens on a turn on from the last page and saves nothing", () => {
		const { view, saves, pastEnd } = open({ word: 2000 });
		view.step(1);
		expect(pastEnd).toHaveBeenLastCalledWith(true);
		view.turnTo(3);
		expect(pastEnd).toHaveBeenCalledTimes(1);
		expect(saves).toEqual([]);
	});

	it("a turn back closes it on the last page without turning", () => {
		const { view, saves, pastEnd, shown } = open({ word: 2000 });
		view.step(1);
		view.step(-1);
		expect(pastEnd).toHaveBeenLastCalledWith(false);
		expect(shown.at(-1)).toBe(2);
		expect(saves).toEqual([]);
		view.step(-1);
		expect(shown.at(-1)).toBe(1);
		expect(saves).toEqual([1000]);
	});

	it("a tap turn back or a jump elsewhere closes it", () => {
		const { view, pastEnd, shown } = open({ word: 2000 });
		view.turnTo(3);
		expect(pastEnd).toHaveBeenLastCalledWith(true);
		view.turnTo(1);
		expect(pastEnd).toHaveBeenLastCalledWith(false);
		expect(shown.at(-1)).toBe(1);
		view.turnTo(2);
		view.step(1);
		view.jumpTo(0);
		expect(pastEnd).toHaveBeenLastCalledWith(false);
	});

	it("never opens without an offer, so the last page stays as it was", () => {
		const { view, pastEnd, saves } = open({ word: 2000, isOffered: false });
		view.step(1);
		view.turnTo(5);
		expect(pastEnd).not.toHaveBeenCalled();
		view.step(-1);
		expect(saves).toEqual([1000]);
	});

	it("opens from the last spread of double page", () => {
		const { view, pastEnd } = open({ word: 0, pageCount: 6 });
		view.setSpreads(
			spreadPlan(
				planSpreads({
					pageCount: 6,
					coverAlone: true,
					offset: false,
					direction: "ltr",
					isWide: () => false,
				}),
			),
		);
		view.step(1);
		view.step(1);
		view.step(1);
		expect(pastEnd).not.toHaveBeenCalled();
		view.step(1);
		expect(pastEnd).toHaveBeenLastCalledWith(true);
	});
});
