import type { EqualRun } from "./book-revisions";
import { buildWordIndexFromTokenizer, type TokenizerVersion } from "./tokenizer";
import { WordIndex, wordPos } from "./word-index";

export type RetokenizeMap = {
	/** From the `from` tokenizer's words to the `to` tokenizer's, over the same text. */
	runs: EqualRun[];
	wordsBefore: number;
	wordsAfter: number;
	/**
	 * Words only the `to` tokenizer counts: what the `from` one dropped. A
	 * legacy heading line's `#` marker is not one: the reader hides it.
	 */
	missing: number;
};

/**
 * The exact word map between two tokenizers' counts of one text. Both count
 * from the same characters, so each old word is the new word holding its
 * first character; an alignment is not needed and refuses texts where the old
 * tokenizer dropped most words. Old words that land on a new word already
 * taken (one new word where the old tokenizer counted two) are left out.
 */
export function retokenizeMap(
	content: string,
	from: TokenizerVersion = 1,
	to: TokenizerVersion = 2,
): RetokenizeMap {
	const before = WordIndex.build(content, from);
	const after = WordIndex.build(content, to);
	const runs: EqualRun[] = [];
	let taken = -1;
	let j = 0;
	for (let i = 0; i < before.wordCount && after.wordCount > 0; i++) {
		const byte = before.byteOf(wordPos(i));
		while (j + 1 < after.wordCount && after.byteOf(wordPos(j + 1)) <= byte) j++;
		let target = j;
		if (after.byteOf(wordPos(j)) < byte && !holdsChar(content, after, j, before.charOf(i)))
			target = j + 1;
		if (target <= taken || target >= after.wordCount) continue;
		taken = target;
		const last = runs[runs.length - 1];
		if (last && last.from + last.length === i && last.to + last.length === target) last.length++;
		else runs.push({ from: i, to: target, length: 1 });
	}
	return {
		runs,
		wordsBefore: before.wordCount,
		wordsAfter: after.wordCount,
		missing: uncoveredWords(content, from, after),
	};
}

const HEADING_MARKER = /^#{1,6} /;

/**
 * A new word is missing when the old tokenizer keeps none of its characters:
 * a word split off an old one (an opening quote after a full stop) still holds
 * letters the old one kept, while a dropped symbol or ideograph holds none, even
 * glued to a kept word.
 */
function uncoveredWords(content: string, from: TokenizerVersion, after: WordIndex): number {
	let count = 0;
	for (let word = 0; word < after.wordCount; word++) {
		const char = after.charOf(word);
		const end = word + 1 < after.wordCount ? after.charOf(word + 1) : content.length;
		if (buildWordIndexFromTokenizer(content.slice(char, end), from).length > 0) continue;
		const isMarker =
			(char === 0 || content.startsWith("\n\n", char - 2)) &&
			HEADING_MARKER.test(content.slice(char, char + 7));
		if (!isMarker) count++;
	}
	return count;
}

function holdsChar(content: string, index: WordIndex, word: number, char: number): boolean {
	return char < index.charOf(word + 1) && !/\s/.test(content.slice(index.charOf(word), char));
}
