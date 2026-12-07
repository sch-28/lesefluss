import type { Block } from "@lesefluss/core";

/** First word whose first character is at or after `char`; the word count past the last word. */
export function wordAtOrAfterChar(wordChars: Int32Array, char: number): number {
	let lo = 0;
	let hi = wordChars.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (wordChars[mid] < char) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

export function byStart(blocks: readonly Block[]): Block[] {
	return [...blocks].sort((a, b) => a.start - b.start);
}

export function blockAlignedCut(blocks: readonly Block[], at: number): number {
	const holder = blocks[firstBlockAfter(blocks, at - 1) - 1];
	if (!holder || holder.start >= at || at >= holder.end) return at;
	return holder.children?.length ? blockAlignedCut(byStart(holder.children), at) : holder.start;
}

/** Index of the first block starting after `offset`. */
function firstBlockAfter(blocks: readonly Block[], offset: number): number {
	let lo = 0;
	let hi = blocks.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (blocks[mid].start <= offset) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** A sentence end before the whitespace that ends a word, closing quotes and brackets allowed. */
const SENTENCE_END =
	/[.!?\u2026\u3002\uff01\uff1f]["'\u201d\u2019\u00bb)\]\u300d\u300f\uff09]*\s*$/u;

/** Cut points of one chapter's range, in text order; it keeps the word count of the open piece. */
export class RangeSplitter {
	private pieceWord = 0;
	private cuts: number[] = [];

	constructor(
		private readonly text: string,
		private readonly wordChars: Int32Array,
		private readonly maxWords: number,
	) {}

	split(blocks: readonly Block[], from: number, to: number): number[] {
		this.pieceWord = this.wordAt(from);
		this.cuts = [];
		this.walk(blocks, from, to);
		return this.cuts;
	}

	private wordAt(char: number): number {
		return wordAtOrAfterChar(this.wordChars, char);
	}

	private cutAt(char: number, word: number): void {
		this.cuts.push(char);
		this.pieceWord = word;
	}

	private walk(blocks: readonly Block[], from: number, to: number): void {
		let cursor = from;
		for (let i = Math.max(0, firstBlockAfter(blocks, from) - 1); i < blocks.length; i++) {
			const block = blocks[i];
			if (block.start >= to) break;
			const start = Math.max(block.start, cursor);
			const end = Math.min(block.end, to);
			if (end <= start) continue;
			this.overflow(undefined, cursor, start);
			const startWord = this.wordAt(start);
			if (start > from && startWord - this.pieceWord >= this.maxWords) this.cutAt(start, startWord);
			this.overflow(block, start, end);
			cursor = end;
		}
		this.overflow(undefined, cursor, to);
	}

	/** Cuts inside a block, or the text between blocks, only when it alone is over the limit. */
	private overflow(block: Block | undefined, from: number, to: number): void {
		if (to <= from || this.wordAt(to) - this.wordAt(from) <= this.maxWords) return;
		if (block?.children?.length) this.walk(byStart(block.children), from, to);
		else this.cutText(from, to);
	}

	private cutText(from: number, to: number): void {
		const { wordChars, maxWords } = this;
		const firstWord = this.wordAt(from);
		const endWord = this.wordAt(to);
		const window = Math.max(1, maxWords >> 2);
		for (;;) {
			const target = Math.max(this.pieceWord + maxWords, firstWord + 1);
			if (target >= endWord) return;
			const last = Math.min(endWord - 1, target + window);
			const word =
				this.findBreak(target, last, (gap) => gap.includes("\n")) ??
				this.findBreak(target, last, (gap) => SENTENCE_END.test(gap)) ??
				target;
			this.cutAt(wordChars[word], word);
		}
	}

	/** The first word in `[first, last]` whose gap from the word before passes `test`. */
	private findBreak(first: number, last: number, test: (gap: string) => boolean): number | null {
		const { wordChars } = this;
		const text = this.text;
		for (let w = first; w <= last; w++) {
			if (test(text.slice(wordChars[w - 1], wordChars[w]))) return w;
		}
		return null;
	}
}
