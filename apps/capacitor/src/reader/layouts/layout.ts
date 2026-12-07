import type { BookRenderer } from "../book-renderer";
import type { SectionTextMap } from "../dom/word-ranges";
import type { KeptWord, PositionController, PositionView } from "../position/controller";

/** Words `[start, end)`. */
export type WordSpan = { start: number; end: number };

/** The controller's input side: a layout reports the user's navigation and relayouts, never a position. */
export type NavigationSink = Pick<
	PositionController,
	"press" | "release" | "wheel" | "key" | "scroll" | "scrollEnd" | "turn" | "relayout" | "rested"
>;

/**
 * One way of laying the book out (scroll or page). The controller decides
 * where the reader is; a layout only shows a word, reports what the user did,
 * and answers where words are.
 */
export interface ReaderLayout {
	/** Puts the layout into `host`, which gives it its size. */
	render(host: HTMLElement): void;
	/** Shows `kept`: the PositionView's seek. */
	goToWord(kept: KeptWord): number | null;
	sample(): KeptWord | null;
	offsetOf(word: number): number | null;
	height(): number;
	/** The view is scrolled as far down as it goes, so the kept word may sit below the top. */
	atEnd?(): boolean;
	/** The words on screen, or null before anything is laid out. */
	visibleWords(): WordSpan | null;
	/** Screen rects of the span's laid-out words, for decorations. */
	rectsFor(span: WordSpan): DOMRect[];
	/** Starts reporting input to `sink`; returns the stop. */
	onUserNavigate(sink: NavigationSink): () => void;
	/** Calls `listener` with the sections in the DOM now, after every change and after every relayout; returns the stop. */
	onSectionsChange(listener: SectionsListener): () => void;
	/** Something the layout cannot observe changed (a font setting): lay out again, then the sink re-seeks. */
	relayout(): void;
	destroy(): void;
}

export function positionViewOf(layout: ReaderLayout): PositionView {
	return {
		sample: () => layout.sample(),
		offsetOf: (word) => layout.offsetOf(word),
		seek: (kept) => layout.goToWord(kept),
		height: () => layout.height(),
		atEnd: () => layout.atEnd?.() ?? false,
	};
}

export type MountedSection = { index: number; el: HTMLElement; textMap: SectionTextMap };

export type SectionsListener = (sections: readonly MountedSection[]) => void;

export function sectionsEmitter(current: () => readonly MountedSection[]) {
	const listeners = new Set<SectionsListener>();
	return {
		emit: () => {
			for (const listener of listeners) listener(current());
		},
		subscribe(listener: SectionsListener) {
			listeners.add(listener);
			listener(current());
			return () => void listeners.delete(listener);
		},
	};
}

/** A word whose text has no box (alt text kept for lookup) takes the next boxed word's. */
const BOXLESS_SCAN = 32;

/** The first line box of `word`, or of the next word that has one. */
export function lineRectOf(section: MountedSection, word: number): DOMRect | null {
	const end = Math.min(section.textMap.section.endWord, word + BOXLESS_SCAN);
	for (let w = word; w < end; w++) {
		// A word right after a hyphen at a column's end also gets an empty-width rect in that column (Readest's paginator).
		const rects = section.textMap.wordRange(w)?.getClientRects() ?? [];
		const rect = [...rects].find((r) => r.width > 0 && r.height > 0);
		if (rect) return rect;
	}
	return null;
}

/** The first word in `[from, to)` for which `holds` is true, `to` when none; `holds` must be monotonic. */
export function firstWordWhere(from: number, to: number, holds: (word: number) => boolean): number {
	let lo = from;
	let hi = to;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (holds(mid)) hi = mid;
		else lo = mid + 1;
	}
	return lo;
}

export function rectsInSections(sections: readonly MountedSection[], span: WordSpan): DOMRect[] {
	const rects: DOMRect[] = [];
	for (const { textMap } of sections) {
		const { startWord, endWord } = textMap.section;
		const first = Math.max(span.start, startWord);
		const last = Math.min(span.end, endWord) - 1;
		if (last < first) continue;
		const from = textMap.wordRange(first);
		const to = textMap.wordRange(last);
		if (!from || !to) continue;
		from.setEnd(to.endContainer, to.endOffset);
		rects.push(...from.getClientRects());
	}
	return rects;
}

export function sectionHolding(
	sections: readonly MountedSection[],
	word: number,
): MountedSection | undefined {
	return sections.find(
		({ textMap }) => word >= textMap.section.startWord && word < textMap.section.endWord,
	);
}

const rootOwners = new WeakMap<BookRenderer, () => void>();

/**
 * One layout lays out a renderer's root at a time. A remount's new layout is
 * built before the old one is destroyed, so claiming first takes the old
 * one's DOM down; the returned release takes this one's down unless a newer
 * layout already did.
 */
export function claimRoot(renderer: BookRenderer, takeDown: () => void): () => void {
	rootOwners.get(renderer)?.();
	rootOwners.set(renderer, takeDown);
	return () => {
		if (rootOwners.get(renderer) !== takeDown) return;
		rootOwners.delete(renderer);
		takeDown();
	};
}
