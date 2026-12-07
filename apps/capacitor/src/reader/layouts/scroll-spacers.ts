import type { Section } from "../model/book-model";
import type { MountedSection } from "./layout";

export type Reserve = {
	readonly el: HTMLElement;
	/** Px of blank room standing for the sections above the first mounted one. */
	height(): number;
	/** Takes `section` out and keeps its room: `next`, the section after it, stays where it was. */
	hold(section: MountedSection, next: MountedSection): void;
	/** Puts `section` back above `next` out of the room; returns how far `next` still moved. */
	restore(section: MountedSection, next: MountedSection): number;
	/**
	 * At rest: no room above the book's first section, and room for a fling up above any other
	 * once none is left. Returns how far `first`, the first mounted section, moved.
	 */
	fit(section: Section, first: MountedSection): number;
	clear(): void;
};

/**
 * One blank box at the top of the text, for the sections not mounted above it. A scrollTop
 * write cancels a running fling (LESE-381), so sections leave and come back above the screen
 * through this box instead, in either direction, and nothing below them moves.
 */
export function createReserve(doc: Document, flow: HTMLElement): Reserve {
	const el = doc.createElement("div");
	el.className = "lf-spacer";
	let px = 0;
	const size = (next: number) => {
		px = Math.max(0, next);
		el.style.height = `${px}px`;
	};
	const topOf = (e: Element) => e.getBoundingClientRect().top;
	/** Runs `change` and takes `anchor`'s move out of the room; margins collapse anew as it resizes, so twice. */
	const absorbing = (anchor: Element, change: () => void) => {
		const before = topOf(anchor);
		change();
		for (let pass = 0; pass < 2; pass++) {
			const drift = topOf(anchor) - before;
			if (drift === 0 || (drift > 0 && px === 0)) return drift;
			size(px - drift);
		}
		return topOf(anchor) - before;
	};
	return {
		el,
		height: () => px,
		hold: (section, next) => void absorbing(next.el, () => section.el.remove()),
		restore: (section, next) => absorbing(next.el, () => next.el.before(section.el)),
		fit(section, first) {
			if (!el.isConnected) flow.prepend(el);
			const room = section.index && (px || roomAbove(section, first.el));
			if (room === px) return 0;
			const before = topOf(first.el);
			size(room);
			return topOf(first.el) - before;
		},
		clear: () => size(0),
	};
}

/** Room for the words above `section` at its own height per word, generous: the reserve drains as they mount. */
function roomAbove({ startWord, endWord }: Section, el: Element): number {
	const words = endWord - startWord;
	// A section of a few words (a title page, an image) says nothing about the rest's height.
	if (words < 20) return 0;
	return Math.ceil((1.25 * el.getBoundingClientRect().height * startWord) / words);
}
