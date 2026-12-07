import type { EqualRun } from "../book-revisions";
import type { WordIndex } from "../word-index";
import { checkBookMarkup } from "./codec";
import { isTextOffsetBoundary, textOffset } from "./offsets";
import type { Block, BookMarkup, Mark, TextOffset, TextRange } from "./types";

/** A text and its words, counted by the tokenizer the runs were aligned with. */
export type ProjectionText = { text: string; index: WordIndex };

/**
 * Markup of one text placed on another the aligner matched it to: `runs` lead
 * from `from`'s words to `to`'s. A range keeps the words it covers that `to`
 * has, and its character offsets inside a word that both texts share; a range
 * left with no word of `to` is dropped, nested blocks with their parent. A
 * point (an image, a chapter start, an empty block) moves forward to the next
 * word `to` has.
 * Null when the result does not pass `checkBookMarkup` over `to`'s text.
 */
export function projectBookMarkup(
	markup: BookMarkup,
	from: ProjectionText,
	to: ProjectionText,
	runs: readonly EqualRun[],
): BookMarkup | null {
	const map = offsetMap(from, to, runs);
	const range = <T extends TextRange>(r: T): T | null => {
		const start = map.start(r.start);
		const end = map.end(r.end);
		if (start > end || (start === end && r.start < r.end)) return null;
		return { ...r, start: textOffset(start), end: textOffset(end) };
	};
	const point = (at: TextOffset) => textOffset(map.start(at));

	// An empty block (a blank cell, a scene break) has no word to keep it: it is a point, held
	// inside its parent so a trailing blank cell does not move into the next row.
	const block = (b: Block, outer: TextRange | null): Block | null => {
		if (b.start !== b.end) return range(b);
		const p = point(b.start);
		const held = outer ? Math.min(Math.max(p, outer.start), outer.end) : p;
		return { ...b, start: textOffset(held), end: textOffset(held) };
	};
	const blocks = (list: readonly Block[], outer: TextRange | null): Block[] =>
		list.flatMap((b) => {
			const placed = block(b, outer);
			if (!placed) return [];
			return [b.children ? { ...placed, children: blocks(b.children, placed) } : placed];
		});
	const marks = markup.marks.flatMap((m): Mark[] => {
		const placed = range(m);
		if (!placed) return [];
		return [placed.type === "internalLink" ? { ...placed, target: point(placed.target) } : placed];
	});

	const projected: BookMarkup = {
		formatVersion: markup.formatVersion,
		blocks: blocks(markup.blocks, null),
		marks,
		headings: markup.headings.flatMap((h) => range(h) ?? []),
		chapters: markup.chapters.map((c) => ({ ...c, start: point(c.start) })),
		imageAnchors: markup.imageAnchors.map((a) => ({ ...a, at: point(a.at) })),
		pageBreaks: markup.pageBreaks.map((p) => ({ ...p, at: point(p.at) })),
	};
	const check = checkBookMarkup(JSON.parse(JSON.stringify(projected)), to.text);
	return check.ok ? check.markup : null;
}

type Spans = { starts: Int32Array; ends: Int32Array; text: string };

function spansOf({ text, index }: ProjectionText): Spans {
	const n = index.wordCount;
	const starts = new Int32Array(n);
	const ends = new Int32Array(n);
	for (let w = 0; w < n; w++) starts[w] = index.charOf(w);
	for (let w = 0; w < n; w++) {
		const next = w + 1 < n ? (starts[w + 1] as number) : text.length;
		ends[w] = (starts[w] as number) + text.slice(starts[w], next).trimEnd().length;
	}
	return { starts, ends, text };
}

/** Last word starting at or before `offset`; -1 when none does. */
function wordAtOrBefore(starts: Int32Array, offset: number): number {
	let lo = 0;
	let hi = starts.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if ((starts[mid] as number) <= offset) {
			found = mid;
			lo = mid + 1;
		} else hi = mid - 1;
	}
	return found;
}

type Landing = { word: number; exact: boolean } | null;

/**
 * Where `from`'s word lands in `to`: exactly inside a run, else on the first
 * word of the next run (forward) or the last of the previous one (backward);
 * null past the last run forward or before the first backward.
 */
function landing(runs: readonly EqualRun[], word: number, forward: boolean): Landing {
	let lo = 0;
	let hi = runs.length - 1;
	let before = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if ((runs[mid] as EqualRun).from <= word) {
			before = mid;
			lo = mid + 1;
		} else hi = mid - 1;
	}
	const run = runs[before];
	if (run && word < run.from + run.length) return { word: run.to + word - run.from, exact: true };
	if (forward) {
		const next = runs[before + 1];
		return next ? { word: next.to, exact: false } : null;
	}
	return run ? { word: run.to + run.length - 1, exact: false } : null;
}

function offsetMap(from: ProjectionText, to: ProjectionText, runs: readonly EqualRun[]) {
	const a = spansOf(from);
	const b = spansOf(to);
	const boundary = (offset: number, lowest: number) => {
		let o = offset;
		while (o > lowest && !isTextOffsetBoundary(b.text, o)) o--;
		return o;
	};
	return {
		/** A range start or a point: the first character from `offset` on that `to` keeps. */
		start(offset: number): number {
			const w = wordAtOrBefore(a.starts, offset);
			const inside = w >= 0 && offset < (a.ends[w] as number);
			const target = landing(runs, inside ? w : w + 1, true);
			if (!target) return b.text.length;
			const start = b.starts[target.word] as number;
			if (!inside || !target.exact) return start;
			const into = Math.min(
				offset - (a.starts[w] as number),
				(b.ends[target.word] as number) - start,
			);
			return boundary(start + into, start);
		},
		/** A range end: just past the last character before `offset` that `to` keeps. */
		end(offset: number): number {
			const w = wordAtOrBefore(a.starts, offset - 1);
			if (w < 0) return 0;
			const target = landing(runs, w, false);
			if (!target) return 0;
			const start = b.starts[target.word] as number;
			const end = b.ends[target.word] as number;
			const inside = offset - 1 < (a.ends[w] as number);
			if (!inside || !target.exact) return end;
			return boundary(Math.min(start + offset - (a.starts[w] as number), end), start);
		},
	};
}
