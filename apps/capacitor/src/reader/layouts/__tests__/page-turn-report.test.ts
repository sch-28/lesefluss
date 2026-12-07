import { WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import { createPageLayout } from "../page-layout";

function pagesOver(animate: boolean) {
	const text = "one two three four five six";
	const model = buildBookModel(text, null, WordIndex.build(text));
	const layout = createPageLayout(new BookRenderer(model, {}), {
		animate,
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
