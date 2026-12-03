import { lineRectOf, type MountedSection, type WordSpan } from "./layout";
import type { Chunk } from "./page-chunks";
import { fromReadingStart } from "./page-direction";

export type SpanPages = { page: number; pages: number };

type Shown = { placed: MountedSection | null; shown: Chunk | null; stride: number | null };

/** The screen a word or rect is on among the screens of the chunk on show. */
export function chunkScreens(at: () => Shown & { rtl: boolean }) {
	const pageOfRect = (rect: DOMRect) => {
		const { shown, stride, rtl } = at();
		const box = shown?.el.getBoundingClientRect();
		if (!box || stride === null) return 0;
		return Math.floor(fromReadingStart(rect, box, rtl) / stride);
	};
	const pageOfWord = (word: number) => {
		const { placed } = at();
		const rect = placed && lineRectOf(placed, word);
		return rect ? pageOfRect(rect) : null;
	};
	return { pageOfRect, pageOfWord };
}

/**
 * The screen on show within a span of words and how many screens the span fills,
 * 1-based. Exact inside the chunk on show; beyond it estimated at that chunk's
 * words per screen, since the other chunks are not laid out. Null when the screen
 * on show is outside the span.
 */
export function pagesInSpan(
	{ start, end }: WordSpan,
	shown: Chunk | null,
	at: SpanPages,
	pageOfWord: (word: number) => number | null,
): SpanPages | null {
	if (!shown || start >= shown.endWord || end <= shown.startWord) return null;
	const perPage = Math.max(1, (shown.endWord - shown.startWord) / at.pages);
	const firstPage = start > shown.startWord ? (pageOfWord(start) ?? 0) : 0;
	const lastPage = end < shown.endWord ? (pageOfWord(end - 1) ?? at.pages - 1) : at.pages - 1;
	if (at.page < firstPage || at.page > lastPage) return null;
	const before = Math.ceil(Math.max(0, shown.startWord - start) / perPage);
	const after = Math.ceil(Math.max(0, end - shown.endWord) / perPage);
	return {
		page: before + Math.max(0, at.page - firstPage) + 1,
		pages: before + Math.max(0, lastPage - firstPage) + 1 + after,
	};
}
