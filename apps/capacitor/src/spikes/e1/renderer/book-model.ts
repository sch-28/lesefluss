import { WordIndex } from "@lesefluss/core";

export type Block = {
	/** UTF-16 offset of the block's first rendered character in the content. */
	startChar: number;
	endChar: number;
	headingLevel: number;
};

export type Section = {
	index: number;
	startWord: number;
	/** Exclusive. */
	endWord: number;
	blocks: Block[];
};

export type BookModel = {
	content: string;
	wordCount: number;
	sections: Section[];
	/** UTF-16 offset of each word's first character. */
	wordChars: Int32Array;
};

const HEADING = /^(#{1,6}) /;

function blocksOf(content: string): Block[] {
	const blocks: Block[] = [];
	let start = 0;
	while (start <= content.length) {
		const sep = content.indexOf("\n\n", start);
		const end = sep === -1 ? content.length : sep;
		const text = content.slice(start, Math.min(end, start + 8));
		const m = HEADING.exec(text);
		const prefix = m ? m[0].length : 0;
		if (end > start + prefix) {
			blocks.push({ startChar: start + prefix, endChar: end, headingLevel: m ? m[1].length : 0 });
		}
		if (sep === -1) break;
		start = sep + 2;
	}
	return blocks;
}

/** Index of the last word whose first character is at or before `char`; -1 before the first word. */
export function wordAtChar(wordChars: Int32Array, char: number): number {
	let lo = 0;
	let hi = wordChars.length - 1;
	if (hi < 0 || char < wordChars[0]) return -1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (wordChars[mid] <= char) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** First word whose first character is at or after `char`; wordCount past the last word. */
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
 * Splits the stored text into sections: one per chapter, and chapters longer
 * than `maxWords` into pieces at block boundaries. A block longer than
 * `maxWords` stays whole. Every word belongs to exactly one section.
 */
export function buildBookModel(
	content: string,
	chapterStartChars: readonly number[],
	maxWords = 6000,
	index: WordIndex = WordIndex.build(content),
): BookModel {
	const wordCount = index.wordCount;
	const wordChars = new Int32Array(wordCount);
	for (let w = 0; w < wordCount; w++) wordChars[w] = index.charOf(w);

	const chapterWords = chapterStartChars
		.map((c) => wordAtOrAfterChar(wordChars, c))
		.sort((a, b) => a - b);
	let nextChapter = 0;

	const sections: Section[] = [];
	let current: Block[] = [];
	let currentStart = 0;
	const close = (endWord: number) => {
		if (current.length === 0) return;
		sections.push({
			index: sections.length,
			startWord: currentStart,
			endWord,
			blocks: current,
		});
		current = [];
		currentStart = endWord;
	};
	for (const block of blocksOf(content)) {
		const first = wordAtOrAfterChar(wordChars, block.startChar);
		const blockEnd = wordAtOrAfterChar(wordChars, block.endChar);
		while (nextChapter < chapterWords.length && chapterWords[nextChapter] < first) nextChapter++;
		const startsChapter = nextChapter < chapterWords.length && chapterWords[nextChapter] < blockEnd;
		if (
			current.length > 0 &&
			first < wordCount &&
			(startsChapter || first - currentStart >= maxWords)
		) {
			close(first);
		}
		current.push(block);
	}
	close(wordCount);
	if (sections.length === 0) sections.push({ index: 0, startWord: 0, endWord: 0, blocks: [] });
	return { content, wordCount, sections, wordChars };
}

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
