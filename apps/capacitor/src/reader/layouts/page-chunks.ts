import type { PageGeometry } from "./page-geometry";
import { chunkStarts } from "./page-geometry";

const HEADING = "h1, h2, h3, h4, h5, h6, .lf-heading";
/** A heading needs at least this many of the next block's lines below it in its column. */
const LINES_AFTER_HEADING = 2;

export type Chunk = { el: HTMLElement; startWord: number; endWord: number };

/**
 * Wraps a section's top-level nodes into chunk divs of about the target
 * word count. Text nodes only move, so the section's text map stays valid.
 */
export function wrapChunks(
	sectionEl: HTMLElement,
	range: { startWord: number; endWord: number },
	target?: number,
): Chunk[] {
	const nodes = [...sectionEl.childNodes];
	const children = nodes.map((node) => {
		const el = node instanceof HTMLElement ? node : null;
		const w = el?.getAttribute("data-w");
		return { word: w == null ? null : Number(w), isHeading: !!el?.matches(HEADING) };
	});
	const starts = chunkStarts(children, target);
	const firstWord = (k: number) =>
		k === 0 ? range.startWord : (children[starts[k]].word ?? range.startWord);
	return starts.map((from, k) => {
		const el = sectionEl.ownerDocument.createElement("div");
		el.className = "lf-chunk";
		el.append(...nodes.slice(from, starts[k + 1] ?? nodes.length));
		sectionEl.append(el);
		const endWord = k + 1 < starts.length ? firstWord(k + 1) : range.endWord;
		return { el, startWord: firstWord(k), endWord };
	});
}

export function unwrapChunks(sectionEl: HTMLElement, chunks: readonly Chunk[]) {
	for (const { el } of chunks) {
		el.replaceWith(...el.childNodes);
	}
	for (const heading of sectionEl.querySelectorAll<HTMLElement>(HEADING))
		heading.style.breakBefore = "";
}

export function styleChunk(el: HTMLElement, geometry: PageGeometry, height: number) {
	const { style } = el;
	style.width = `${geometry.pageWidth}px`;
	style.height = `${height}px`;
	style.setProperty("--lf-page-height", `${height}px`);
	style.columnFill = "auto";
	style.columnGap = `${geometry.columnGap}px`;
	if (geometry.columnsPerPage > 1) {
		style.columnCount = String(geometry.columnsPerPage);
		style.columnWidth = "";
	} else {
		style.columnCount = "";
		style.columnWidth = `${geometry.columnWidth}px`;
	}
}

/**
 * Moves each heading that would end a column to the next one, with the
 * block after it, so a heading always has its first lines below it.
 * Headings are handled in order: each move shifts the ones after it.
 */
export function keepHeadingsWithNext(chunk: HTMLElement, columnStride: number, rtl = false) {
	const headings = [...chunk.querySelectorAll<HTMLElement>(HEADING)];
	for (const heading of headings) heading.style.breakBefore = "";
	for (const heading of headings) {
		const next = heading.nextElementSibling;
		if (!next) continue;
		const box = chunk.getBoundingClientRect();
		const fromStart = (rect: DOMRect) => (rtl ? box.right - rect.right : rect.left - box.left) + 1;
		const column = (rect: DOMRect) => Math.floor(fromStart(rect) / columnStride);
		const own = heading.getClientRects();
		const after = next.getClientRects();
		if (own.length === 0 || after.length === 0) continue;
		const atColumnTop = own[0].top - box.top < 1;
		if (atColumnTop) continue;
		const lineHeight = Number.parseFloat(getComputedStyle(next).lineHeight) || after[0].height;
		const endsColumn =
			column(after[0]) > column(own[own.length - 1]) ||
			(after.length > 1 && after[0].height < LINES_AFTER_HEADING * lineHeight - 1);
		if (endsColumn) heading.style.breakBefore = "column";
	}
}
