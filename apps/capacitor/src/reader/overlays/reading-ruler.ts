import { type RulerBand, rulerBand } from "@/pages/reader/reading-ruler";
import {
	lineRectOf,
	type MountedSection,
	type ReaderLayout,
	sectionHolding,
} from "../layouts/layout";

export type ReadingRuler = {
	/** Lines the band covers; null hides it. */
	setLines(lines: number | null): void;
	/** The reading position's word. */
	setReading(word: number): void;
	/** The spoken word, which the band follows while there is one. */
	setSpoken(word: number | null): void;
	dispose(): void;
};

type Box = { left: number; right: number; top: number; bottom: number };

const lineHeightOf = (el: Element | null | undefined, fallback: number) => {
	const parsed = el ? Number.parseFloat(getComputedStyle(el).lineHeight) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : fallback;
};

/** A page chunk's column grid, read off the styles `styleChunk` wrote. */
function chunkColumns(chunk: HTMLElement, box: Box) {
	const perPage = chunk.style.columnCount === "2" ? 2 : 1;
	const gap = Number.parseFloat(chunk.style.columnGap) || 0;
	const width = (box.right - box.left - (perPage - 1) * gap) / perPage;
	return { stride: width + gap, width };
}

/**
 * The reading ruler: one band over the reading line (or lines), the rest
 * dimmed by its shadow. It sits in the root beside the sections, placed in
 * the root's coordinates, so a scroll or a page turn carries it with the
 * text. It reads word boxes and writes its own node only: it never moves the
 * text, scrolls, turns a page or reports a position.
 */
export function createReadingRuler(
	root: HTMLElement,
	layout: Pick<ReaderLayout, "onSectionsChange">,
): ReadingRuler {
	const band = root.ownerDocument.createElement("div");
	band.className = "lf-ruler";
	band.dataset.nc = "";
	band.setAttribute("aria-hidden", "true");
	band.hidden = true;
	let sections: readonly MountedSection[] = [];
	let lines: number | null = null;
	let reading: number | null = null;
	let spoken: number | null = null;

	const bandFor = (word: number): RulerBand | null => {
		const section = sectionHolding(sections, word);
		const rect = section && lineRectOf(section, word);
		if (!section || !rect || lines === null) return null;
		const origin = root.getBoundingClientRect();
		const rel = (r: Box): Box => ({
			left: r.left - origin.left,
			right: r.right - origin.left,
			top: r.top - origin.top,
			bottom: r.bottom - origin.top,
		});
		const el = section.textMap.wordRange(word)?.startContainer.parentElement;
		const chunk = el?.closest<HTMLElement>(".lf-chunk");
		const box = rel((chunk ?? section.el).getBoundingClientRect());
		const clip = chunk ? { ...box, right: Number.POSITIVE_INFINITY } : box;
		const rects = [{ ...rel(rect), height: rect.height }];
		const columns = chunk ? chunkColumns(chunk, box) : null;
		return rulerBand(rects, clip, box, lineHeightOf(el, rect.height), lines, columns);
	};

	const place = () => {
		if (band.parentNode !== root) root.append(band);
		const word = spoken ?? reading;
		const at = word === null ? null : bandFor(word);
		band.hidden = !at;
		if (!at) return;
		// Edges rounded, not sizes: a rounded height drifts a pixel from the lines it covers.
		const top = Math.round(at.top);
		const left = Math.round(at.left);
		band.style.top = `${top}px`;
		band.style.left = `${left}px`;
		band.style.height = `${Math.round(at.top + at.height) - top}px`;
		band.style.width = `${Math.round(at.left + at.width) - left}px`;
	};

	const stop = layout.onSectionsChange((next) => {
		sections = next;
		place();
	});
	// A band scrolled or turned out of view (a fling, a browse, a detached voice) would still dim the whole view.
	const sight = new IntersectionObserver(([entry]) =>
		band.classList.toggle("lf-ruler-away", !entry.isIntersecting),
	);
	sight.observe(band);

	return {
		setLines(next) {
			lines = next;
			place();
		},
		setReading(word) {
			reading = word;
			place();
		},
		setSpoken(word) {
			spoken = word;
			place();
		},
		dispose() {
			stop();
			sight.disconnect();
			band.remove();
		},
	};
}
