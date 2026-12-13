/** One indexed piece of a book's text; `start` and `length` are in UTF-16 units (JS string index). */
export type Passage = { start: number; length: number };

export const PASSAGE_CHARS = 2000;
const MIN_PASSAGE_CHARS = 1500;

function isSpace(code: number): boolean {
	return code === 32 || code === 10 || code === 9 || code === 13 || code === 0xa0;
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Cuts `text` into passages of about `PASSAGE_CHARS`, each ending after a
 * whitespace when there is one in its last quarter, so a word is never split
 * between two passages; a run without any is cut hard, but never inside a
 * surrogate pair. The passages cover the whole text without gaps.
 */
export function splitPassages(text: string, size = PASSAGE_CHARS): Passage[] {
	const minimum = Math.min(MIN_PASSAGE_CHARS, Math.floor(size * 0.75));
	const passages: Passage[] = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(text.length, start + size);
		if (end < text.length) {
			let cut = end;
			while (cut > start + minimum && !isSpace(text.charCodeAt(cut - 1))) cut--;
			if (cut > start + minimum) end = cut;
			else if (isHighSurrogate(text.charCodeAt(end - 1))) end--;
		}
		passages.push({ start, length: end - start });
		start = end;
	}
	return passages;
}
