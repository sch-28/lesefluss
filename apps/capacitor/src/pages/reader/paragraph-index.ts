import {
	utf8ByteLength,
	utf8ByteLengthOfCodePoint,
	type WordIndex,
	type WordPosition,
	wordPos,
} from "@lesefluss/core";

/**
 * One canonical word's slot in the paragraph text. `charStart`..`charEnd`
 * covers the word plus any trailing whitespace before the next word.
 */
export interface ParagraphWordEntry {
	charStart: number;
	charEnd: number;
	wordIndex: WordPosition;
}

export interface ParagraphIndex {
	paragraphs: string[];
	/** UTF-8 byte offset of each paragraph's first character. */
	paragraphOffsets: number[];
	contentByteLength: number;
}

export function buildParagraphIndex(content: string | null): ParagraphIndex {
	if (!content) return { paragraphs: [], paragraphOffsets: [], contentByteLength: 0 };

	const paras = content.split("\n\n");
	const offsets: number[] = new Array(paras.length);
	let offset = 0;
	for (let i = 0; i < paras.length; i++) {
		offsets[i] = offset;
		offset += utf8ByteLength(paras[i]) + 2; // +2 for the "\n\n" separator (always 2 UTF-8 bytes)
	}
	return { paragraphs: paras, paragraphOffsets: offsets, contentByteLength: offset - 2 };
}

/** Each paragraph's canonical words with paragraph-local char ranges. */
export function paragraphWordEntries(
	paragraphs: readonly string[],
	paragraphOffsets: readonly number[],
	contentByteLength: number,
	wordIndex: WordIndex | null | undefined,
): ParagraphWordEntry[][] {
	if (!wordIndex || paragraphs.length === 0) return paragraphs.map(() => []);
	// Byte offsets only: listEntries() would build a word string per word of the
	// whole book, hundreds of thousands of objects for a long novel, on every open.
	const wordCount = wordIndex.wordCount;
	const byteAt = (k: number) => wordIndex.byteOf(wordPos(k));
	const result: ParagraphWordEntry[][] = new Array(paragraphs.length);
	let cursor = 0;
	for (let p = 0; p < paragraphs.length; p++) {
		const paraText = paragraphs[p];
		const paraByteStart = paragraphOffsets[p];
		// Paragraph end byte = next paragraph's start minus the "\n\n" separator,
		// or the content byte length for the last paragraph. Avoids an extra
		// O(n) UTF-8 scan per paragraph.
		const paraByteEnd =
			p + 1 < paragraphOffsets.length ? paragraphOffsets[p + 1] - 2 : contentByteLength;

		while (cursor < wordCount && byteAt(cursor) < paraByteStart) cursor++;
		let end = cursor;
		while (end < wordCount && byteAt(end) < paraByteEnd) end++;

		const items: ParagraphWordEntry[] = [];
		let i = 0;
		let b = paraByteStart;
		for (let k = cursor; k < end; k++) {
			const wordByte = byteAt(k);
			while (b < wordByte && i < paraText.length) {
				const cp = paraText.codePointAt(i) ?? 0;
				b += utf8ByteLengthOfCodePoint(cp);
				i += cp >= 0x10000 ? 2 : 1;
			}
			const charStart = i;
			const nextByte = k + 1 < end ? byteAt(k + 1) : paraByteEnd;
			while (b < nextByte && i < paraText.length) {
				const cp = paraText.codePointAt(i) ?? 0;
				b += utf8ByteLengthOfCodePoint(cp);
				i += cp >= 0x10000 ? 2 : 1;
			}
			items.push({ charStart, charEnd: i, wordIndex: wordPos(k) });
		}
		result[p] = items;
		cursor = end;
	}
	return result;
}
