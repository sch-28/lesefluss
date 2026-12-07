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
	return { stride: width + gap, width, spread: perPage === 2 };
}

/**
 * One band over the reading line(s), the rest dimmed by its shadow, in the root's coordinates so a
 * scroll or page turn carries it. It writes its own node only: never the text, scroll, page or position.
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
	const state = {
		lines: null as number | null,
		reading: null as number | null,
		spoken: null as number | null,
	};
	let disposed = false;

	const bandFor = (word: number): (RulerBand & { spread: boolean }) | null => {
		if (state.lines === null) return null;
		const section = sectionHolding(sections, word);
		const rect = section && lineRectOf(section, word);
		if (!section || !rect) return null;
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
		const at = rulerBand(rects, clip, box, lineHeightOf(el, rect.height), state.lines, columns);
		return at && { ...at, spread: columns?.spread ?? false };
	};

	const place = () => {
		if (disposed) return;
		if (band.parentNode !== root) root.append(band);
		const word = state.spoken ?? state.reading;
		const at = word === null ? null : bandFor(word);
		band.hidden = !at;
		if (!at) return;
		band.classList.toggle("lf-ruler-spread", at.spread);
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

	const update = (patch: Partial<typeof state>) => {
		Object.assign(state, patch);
		place();
	};

	return {
		setLines: (lines) => update({ lines }),
		setReading: (reading) => update({ reading }),
		setSpoken: (spoken) => update({ spoken }),
		dispose() {
			disposed = true;
			stop();
			sight.disconnect();
			band.remove();
		},
	};
}
