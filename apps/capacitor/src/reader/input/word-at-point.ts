import type { MountedSection } from "../layouts/layout";

export type Caret = { node: Node; offset: number };

type CaretDocument = Document & {
	caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
	caretRangeFromPoint?(x: number, y: number): Range | null;
};

const holds = (rect: DOMRect, x: number, y: number) =>
	x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

/**
 * The caret by hit-testing character boxes, for WebViews with neither caret
 * API (old Boox firmware). Characters of a text node are in reading order, so
 * the first one past the point is found by bisection.
 */
export function bisectCaret(doc: Document, x: number, y: number): Caret | null {
	const el = doc.elementFromPoint(x, y);
	if (!el) return null;
	const range = doc.createRange();
	const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		range.selectNodeContents(node);
		if (![...range.getClientRects()].some((r) => holds(r, x, y))) continue;
		const past = (i: number) => {
			range.setStart(node, i);
			range.setEnd(node, i + 1);
			const r = range.getBoundingClientRect();
			return r.top > y || (r.bottom >= y && r.left > x);
		};
		let lo = 0;
		let hi = node.data.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (past(mid)) hi = mid;
			else lo = mid + 1;
		}
		return { node, offset: Math.max(0, lo - 1) };
	}
	return null;
}

/** caretPositionFromPoint (Chrome 128+), else caretRangeFromPoint, else bisection. */
export function caretAt(doc: Document, x: number, y: number): Caret | null {
	const d = doc as CaretDocument;
	if (typeof d.caretPositionFromPoint === "function") {
		const position = d.caretPositionFromPoint(x, y);
		return position ? { node: position.offsetNode, offset: position.offset } : null;
	}
	if (typeof d.caretRangeFromPoint === "function") {
		const range = d.caretRangeFromPoint(x, y);
		return range ? { node: range.startContainer, offset: range.startOffset } : null;
	}
	return bisectCaret(doc, x, y);
}

/** A caret right after a word's last letter belongs to that word, not the next one. */
function intoWord({ node, offset }: Caret): Caret {
	const text = node.nodeType === Node.TEXT_NODE ? (node as Text).data : "";
	const after = text[offset];
	const before = text[offset - 1];
	const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
	return offset > 0 && isSpace(after) && !isSpace(before)
		? { node, offset: offset - 1 }
		: { node, offset };
}

/** The canonical word at a caret in one of `sections`, or null. */
export function wordAtCaret(sections: readonly MountedSection[], caret: Caret): number | null {
	const section = sections.find((s) => s.el.contains(caret.node));
	if (!section) return null;
	const { node, offset } = intoWord(caret);
	return section.textMap.wordAt(node, offset);
}

export function wordAtPoint(
	sections: readonly MountedSection[],
	x: number,
	y: number,
	caret = caretAt,
): number | null {
	const doc = sections[0]?.el.ownerDocument;
	const hit = doc && caret(doc, x, y);
	return hit ? wordAtCaret(sections, hit) : null;
}
