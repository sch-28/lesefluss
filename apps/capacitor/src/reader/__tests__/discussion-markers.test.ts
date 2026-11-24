import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAR_PX, LINE_PX, mountedLine, TEXT } from "../input/__tests__/input-fixture";
import { sectionsEmitter } from "../layouts/layout";
import { createDiscussionMarkers } from "../overlays/discussion-markers";

const MARKER = { width: 30, height: 14 };
const LINE_END = TEXT.length * CHAR_PX;

/** The paragraph's column box is `columnWidth` wide; a marker measures 30 × 14 where it is placed. */
function setup(columnWidth: number, mounted = true) {
	const { section } = mountedLine();
	const root = section.el.parentElement as HTMLElement;
	vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
		return [new DOMRect(0, 0, columnWidth, LINE_PX)] as unknown as DOMRectList;
	});
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
		this: HTMLElement,
	) {
		if (!this.classList.contains("lf-discussion")) return new DOMRect(0, 0, 0, 0);
		const left = Number.parseFloat(this.style.left) || 0;
		const top = Number.parseFloat(this.style.top) || 0;
		return new DOMRect(left, top, MARKER.width, MARKER.height);
	});
	const markers = createDiscussionMarkers(root, {
		onSectionsChange: sectionsEmitter(() => (mounted ? [section] : [])).subscribe,
	});
	const shown = () => [...root.querySelectorAll<HTMLElement>(".lf-discussion")];
	return { markers, shown };
}

afterEach(() => vi.restoreAllMocks());

describe("comment markers in the text", () => {
	it("sit after the block's last word, centred on its line, with the count", () => {
		const { markers, shown } = setup(400);
		markers.set([{ word: 0, count: 2 }]);
		const [el] = shown();
		expect(el.textContent).toBe("💬 2");
		expect(Number.parseFloat(el.style.left)).toBeGreaterThan(LINE_END);
		expect(Number.parseFloat(el.style.top)).toBe((LINE_PX - MARKER.height) / 2);
		expect(
			el.closest("[aria-hidden=true]"),
			"screen readers get the shell's buttons",
		).not.toBeNull();
		markers.dispose();
		expect(shown()).toEqual([]);
	});

	it("never cover the words: a full last line puts it at the column's right edge one line lower", () => {
		const { markers, shown } = setup(LINE_END + 10);
		markers.set([{ word: 2, count: 1 }]);
		const [el] = shown();
		expect(Number.parseFloat(el.style.left) + MARKER.width).toBe(LINE_END + 10);
		expect(Number.parseFloat(el.style.top), "below the line's box").toBeGreaterThanOrEqual(LINE_PX);
		markers.dispose();
	});

	it("show none for a block whose section is not mounted, and none once cleared", () => {
		const off = setup(400, false);
		off.markers.set([{ word: 0, count: 1 }]);
		expect(off.shown()).toEqual([]);
		off.markers.dispose();

		const { markers, shown } = setup(400);
		markers.set([{ word: 0, count: 1 }]);
		markers.set([]);
		expect(shown()).toEqual([]);
		markers.dispose();
	});

	it("find the marker under a tap within a 44px target, though the layer lets taps through", () => {
		const { markers, shown } = setup(400);
		markers.set([{ word: 0, count: 1 }]);
		const r = shown()[0].getBoundingClientRect();
		const cx = r.left + r.width / 2;
		const cy = r.top + r.height / 2;
		expect(markers.markerAt(cx, cy)).toBe(0);
		expect(
			markers.markerAt(cx, cy + 21),
			"a 14px marker still takes a tap 21px below its centre",
		).toBe(0);
		expect(markers.markerAt(cx + 21, cy)).toBe(0);
		expect(markers.markerAt(cx, cy + 23)).toBeNull();
		expect(markers.markerAt(cx - 40, cy)).toBeNull();
		markers.dispose();
	});
});
