import { type BookModel, type Section, wordAtChar } from "./book-model";

/** One element per block with one text node, so a caret offset maps to a content char by addition. */
export function renderSection(model: BookModel, section: Section): HTMLElement {
	const el = document.createElement("section");
	el.dataset.s = String(section.index);
	for (const b of section.blocks) {
		const block = document.createElement(b.headingLevel ? `h${b.headingLevel}` : "p");
		block.dataset.c = String(b.startChar);
		block.textContent = model.content.slice(b.startChar, b.endChar);
		el.append(block);
	}
	return el;
}

type Caret = { node: Node; offset: number };

function caretAt(x: number, y: number): Caret | null {
	const doc = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
	};
	if (doc.caretPositionFromPoint) {
		const p = doc.caretPositionFromPoint(x, y);
		return p ? { node: p.offsetNode, offset: p.offset } : null;
	}
	const r = document.caretRangeFromPoint(x, y);
	return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

/**
 * The word under the point, scanning down in small steps when the point lands
 * between blocks; null when nothing within `maxDy` is text.
 */
export function wordAtPoint(model: BookModel, x: number, y: number, maxDy = 120): number | null {
	for (let dy = 0; dy <= maxDy; dy += 4) {
		const caret = caretAt(x, y + dy);
		if (!caret || caret.node.nodeType !== Node.TEXT_NODE) continue;
		const block = caret.node.parentElement?.closest<HTMLElement>("[data-c]");
		if (!block) continue;
		const char = Number(block.dataset.c) + caret.offset;
		return Math.max(0, wordAtChar(model.wordChars, char));
	}
	return null;
}

/** The rect of the word's first character, or null when its section is not in the DOM. */
export function wordRect(model: BookModel, root: HTMLElement, word: number): DOMRect | null {
	const char = model.wordChars[word];
	if (char === undefined) return null;
	const blocks = root.querySelectorAll<HTMLElement>("[data-c]");
	let lo = 0;
	let hi = blocks.length - 1;
	if (hi < 0 || Number(blocks[0].dataset.c) > char) return null;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (Number(blocks[mid].dataset.c) <= char) lo = mid;
		else hi = mid - 1;
	}
	const block = blocks[lo];
	const text = block.firstChild;
	const offset = char - Number(block.dataset.c);
	if (!text || offset >= (text.textContent?.length ?? 0)) return null;
	const range = document.createRange();
	range.setStart(text, offset);
	range.setEnd(text, offset + 1);
	return range.getClientRects()[0] ?? null;
}
