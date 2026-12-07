import { vi } from "vitest";
import { BookRenderer } from "../../book-renderer";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import type { MountedSection } from "../../layouts/layout";

export const TEXT = "alpha beta gamma delta";
export const CHAR_PX = 10;
export const LINE_PX = 20;

/** One section, one text node, laid out as a single line of 10px characters at the page's top left. */
export function mountedLine(): { section: MountedSection; node: Text } {
	const model = modelOf(
		TEXT,
		markupOf({
			blocks: [block("paragraph", { start: 0, end: TEXT.length })],
			chapters: [{ title: "a", start: 0 }],
		}),
	);
	const renderer = new BookRenderer(model);
	document.body.replaceChildren(renderer.root);
	const { el, textMap } = renderer.section(0);
	renderer.root.append(el);
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	let node = walker.nextNode() as Text;
	while (node && node.data !== TEXT) node = walker.nextNode() as Text;
	stubLineGeometry(node);
	return { section: { index: 0, el, textMap }, node };
}

function stubLineGeometry(node: Text) {
	const rectOf = (range: Range) => {
		if (range.startContainer !== node) return new DOMRect(0, 0, 0, 0);
		const end = range.endContainer === node ? range.endOffset : node.data.length;
		return new DOMRect(
			range.startOffset * CHAR_PX,
			0,
			(end - range.startOffset) * CHAR_PX,
			LINE_PX,
		);
	};
	vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
		return rectOf(this);
	});
	vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
		return [rectOf(this)] as unknown as DOMRectList;
	});
	vi.spyOn(document, "elementFromPoint").mockImplementation(() => node.parentElement);
}

/** The caret APIs as Chromium answers them: the nearest character boundary. */
export function nearestBoundary(node: Text, x: number) {
	return Math.max(0, Math.min(node.data.length, Math.round(x / CHAR_PX)));
}
