import { afterEach, describe, expect, it, vi } from "vitest";
import { BookRenderer } from "../book-renderer";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import { CHAR_PX, LINE_PX, mountedLine, TEXT } from "../input/__tests__/input-fixture";
import { sectionsEmitter } from "../layouts/layout";
import { blockOf } from "../overlays/block-of";
import { createDiscussionMarkers } from "../overlays/discussion-markers";

const MARKER = { width: 30, height: 14 };
const LINE_END = TEXT.length * CHAR_PX;

/** The paragraph's column box is `columnWidth` wide; a marker measures 30 × 14 where it is placed. */
function setup(columnWidth: number, startMounted = true) {
	let mounted = startMounted;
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
	const sections = sectionsEmitter(() => (mounted ? [section] : []));
	const markers = createDiscussionMarkers(root, { onSectionsChange: sections.subscribe });
	const shown = () => [...root.querySelectorAll<HTMLElement>(".lf-discussion")];
	const mount = (next: boolean) => {
		mounted = next;
		sections.emit();
	};
	return { markers, shown, mount };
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

	it("follow the mounted sections: none and none reported while unmounted, placed again on mount", () => {
		const { markers, shown, mount } = setup(400, false);
		const heard: (readonly number[])[] = [];
		markers.onShown((words) => heard.push(words));
		markers.set([{ word: 0, count: 1 }]);
		expect(shown()).toEqual([]);
		expect(heard.at(-1), "no box to place it in").toEqual([]);
		mount(true);
		expect(shown().map((el) => el.dataset.word)).toEqual(["0"]);
		expect(heard.at(-1), "a scroll or page turn that mounts the block").toEqual([0]);
		mount(false);
		expect(shown()).toEqual([]);
		expect(heard.at(-1)).toEqual([]);
		markers.dispose();
	});

	it("show none once cleared, and an unset listener hears nothing", () => {
		const { markers, shown } = setup(400);
		const heard: (readonly number[])[] = [];
		markers.onShown((words) => heard.push(words));
		markers.set([{ word: 0, count: 1 }]);
		markers.onShown(null);
		markers.set([]);
		expect(shown()).toEqual([]);
		expect(heard).toEqual([[0]]);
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

describe("the block a marker ends", () => {
	it("is the innermost rendered block: a term, its details, an aside, an epigraph, a footnote", () => {
		const parts = ["term", "details", "aside", "epigraph", "note"];
		const text = parts.join(" ");
		const starts = parts.map((_, i) => parts.slice(0, i).join(" ").length + (i ? 1 : 0));
		const at = (i: number) => ({ start: starts[i], end: starts[i] + parts[i].length });
		const list = { start: starts[0], end: starts[1] + parts[1].length };
		const model = modelOf(
			text,
			markupOf({
				blocks: [
					block("definitionList", list, {
						children: [block("definitionTerm", at(0)), block("definitionDetails", at(1))],
					}),
					block("aside", at(2)),
					block("epigraph", at(3)),
					block("footnote", at(4), { id: "n1" }),
				],
				chapters: [{ title: "a", start: 0 }],
			}),
		);
		const renderer = new BookRenderer(model);
		document.body.replaceChildren(renderer.root);
		const { el, textMap } = renderer.section(0);
		renderer.root.append(el);
		const tags = parts.map((_, word) => {
			const found = blockOf([{ index: 0, el, textMap }], word);
			return found && `${found.localName}${found.className ? `.${found.className}` : ""}`;
		});
		expect(tags).toEqual(["dt", "dd", "aside", "div.lf-epigraph", "div.lf-footnote"]);
	});
});
