import {
	type Block,
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	parseBookMarkup,
	type TextOffset,
	textOffset,
	type WordIndex,
} from "@lesefluss/core";

/**
 * A piece of the book rendered as one unit: a chapter, or part of one. Covers
 * `[start, end)` of the text; the sections of a book tile the whole text.
 */
export interface Section {
	index: number;
	start: TextOffset;
	end: TextOffset;
	/** First word starting at or after `start`; `endWord` when the section has none. */
	startWord: number;
	/** Exclusive. */
	endWord: number;
	/** The top-level blocks inside the section, in text order. */
	blocks: Block[];
}

export interface BookModel {
	text: string;
	markup: BookMarkup;
	/** UTF-16 offset of each word's first character. */
	wordChars: Int32Array;
	sections: Section[];
}

/** Large enough for most chapters, small enough to render in one frame on a slow phone. */
export const MAX_SECTION_WORDS = 6000;

export function buildBookModel(
	text: string,
	markupJson: string | null,
	wordIndex: WordIndex,
	maxWords = MAX_SECTION_WORDS,
): BookModel {
	const markup = (markupJson && parseBookMarkup(markupJson, text)) || plainTextMarkup(text);
	const wordChars = new Int32Array(wordIndex.wordCount);
	for (let w = 0; w < wordChars.length; w++) wordChars[w] = wordIndex.charOf(w);
	return { text, markup, wordChars, sections: buildSections(text, markup, wordChars, maxWords) };
}

/**
 * Interim stand-in for a book without markup: one paragraph per blank-line
 * run. LESE-92.16 replaces it with the adapter that reads the legacy columns.
 */
export function plainTextMarkup(text: string): BookMarkup {
	const blocks: Block[] = [];
	const separator = /\n{2,}/g;
	let start = 0;
	for (const match of text.matchAll(separator)) {
		if (match.index > start)
			blocks.push({ kind: "paragraph", start: textOffset(start), end: textOffset(match.index) });
		start = match.index + match[0].length;
	}
	if (text.length > start)
		blocks.push({ kind: "paragraph", start: textOffset(start), end: textOffset(text.length) });
	return {
		formatVersion: BOOK_FORMAT_VERSION,
		blocks,
		marks: [],
		headings: [],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	};
}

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

/**
 * One section per chapter, and a chapter over `maxWords` into pieces at
 * top-level block boundaries. A chapter start inside a top-level block moves
 * back to that block's start, so no block is ever cut. A single block over
 * `maxWords` stays whole.
 */
export function buildSections(
	text: string,
	markup: BookMarkup,
	wordChars: Int32Array,
	maxWords = MAX_SECTION_WORDS,
): Section[] {
	const blocks = [...markup.blocks].sort((a, b) => a.start - b.start);
	const cuts = new Set<number>([0]);
	for (const chapter of markup.chapters) cuts.add(blockAlignedCut(blocks, chapter.start));

	const sortedCuts = [...cuts].sort((a, b) => a - b);
	const bounds: number[] = [];
	for (let i = 0; i < sortedCuts.length; i++) {
		const from = sortedCuts[i];
		const to = sortedCuts[i + 1] ?? text.length;
		bounds.push(from);
		for (const piece of splitLongRange(blocks, wordChars, from, to, maxWords)) bounds.push(piece);
	}

	const sections: Section[] = [];
	let nextBlock = 0;
	for (let i = 0; i < bounds.length; i++) {
		const start = bounds[i];
		const end = bounds[i + 1] ?? text.length;
		if (end <= start && !(sections.length === 0 && i === bounds.length - 1)) continue;
		const first = nextBlock;
		while (nextBlock < blocks.length && blocks[nextBlock].start < end) nextBlock++;
		sections.push({
			index: sections.length,
			start: textOffset(start),
			end: textOffset(end),
			startWord: wordAtOrAfterChar(wordChars, start),
			endWord: wordAtOrAfterChar(wordChars, end),
			blocks: blocks.slice(first, nextBlock),
		});
	}
	return sections;
}

function blockAlignedCut(blocks: readonly Block[], at: number): number {
	const before = blocks[firstBlockAfter(blocks, at - 1) - 1];
	return before && before.start < at && at < before.end ? before.start : at;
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

/** Cut points inside `[from, to)`, each at a top-level block start. */
function splitLongRange(
	blocks: readonly Block[],
	wordChars: Int32Array,
	from: number,
	to: number,
	maxWords: number,
): number[] {
	const cuts: number[] = [];
	let pieceWord = wordAtOrAfterChar(wordChars, from);
	for (let i = firstBlockAfter(blocks, from); i < blocks.length && blocks[i].start < to; i++) {
		const block = blocks[i];
		const blockWord = wordAtOrAfterChar(wordChars, block.start);
		if (blockWord - pieceWord >= maxWords) {
			cuts.push(block.start);
			pieceWord = blockWord;
		}
	}
	return cuts;
}

/** The section holding `word`; the last section past the end. */
export function sectionOfWord(model: BookModel, word: number): Section {
	const { sections } = model;
	let lo = 0;
	let hi = sections.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (sections[mid].startWord <= word) lo = mid;
		else hi = mid - 1;
	}
	return sections[lo];
}
