import type { BookWords } from "@/pages/reader/use-saved-highlight";
import type { PageRect } from "./page-content";
import type { PageWord } from "./page-words";

/** The book words a page word holds, both ends included; null where it is not linked to the book's text. */
export function bookSpanOf(word: PageWord | undefined): BookWords | null {
	if (word?.book == null) return null;
	return { start: word.book, end: word.book + Math.max(1, word.nth.end - word.nth.start) - 1 };
}

/** One box per line run of the words sharing a key, so the gaps between them are filled as in text. */
export function lineBoxes(
	words: readonly PageWord[],
	keyOf: (word: PageWord) => string | null,
): { rect: PageRect; key: string }[] {
	const boxes: { rect: PageRect; key: string }[] = [];
	let runOf: string | null = null;
	for (const word of words) {
		const key = keyOf(word);
		const isRun = key !== null && key === runOf;
		runOf = key;
		if (key === null) continue;
		for (const rect of word.rects) {
			const last = boxes.at(-1);
			const isSameLine =
				isRun &&
				!!last &&
				Math.abs(last.rect.y - rect.y) < rect.height / 2 &&
				rect.x >= last.rect.x;
			if (!last || !isSameLine) {
				boxes.push({ rect: { ...rect }, key });
				continue;
			}
			const right = Math.max(last.rect.x + last.rect.width, rect.x + rect.width);
			const bottom = Math.max(last.rect.y + last.rect.height, rect.y + rect.height);
			last.rect.y = Math.min(last.rect.y, rect.y);
			last.rect.width = right - last.rect.x;
			last.rect.height = bottom - last.rect.y;
		}
	}
	return boxes;
}
