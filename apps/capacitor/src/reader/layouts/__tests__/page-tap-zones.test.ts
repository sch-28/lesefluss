import type { TapZonePreset } from "@lesefluss/core";
import { WordIndex } from "@lesefluss/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { buildBookModel } from "../../model/book-model";
import { createPageLayout } from "../page-layout";

function pagesWith(tapZones?: TapZonePreset) {
	const text = "one two three four five six";
	const model = buildBookModel(text, null, WordIndex.build(text));
	const layout = createPageLayout(new BookRenderer(model, {}), {
		animate: false,
		tapZones,
		yieldToBrowser: async () => {},
	});
	const host = document.createElement("div");
	Object.defineProperty(host, "clientWidth", { value: 400 });
	document.body.append(host);
	vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1200);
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
	const view = layout.end.closest(".lf-pages") as HTMLElement;
	vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
	layout.turn(1);
	const tap = (x: number) => {
		const before = layout.where().page;
		view.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: 200, bubbles: true }));
		return layout.where().page - before;
	};
	return { layout, tap };
}

describe("a tap on a text book's page follows the tap-zone preset (LESE-290)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it.each([
		[undefined, -1, 1],
		["default", -1, 1],
		["swapped", 1, -1],
		["forward", 1, 1],
	] as const)("%s: the left side turns %i, the right %i", (preset, left, right) => {
		const { layout, tap } = pagesWith(preset);
		expect(tap(10)).toBe(left);
		layout.turn(left === 1 ? -1 : 1);
		expect(tap(290)).toBe(right);
		layout.destroy();
	});
});
