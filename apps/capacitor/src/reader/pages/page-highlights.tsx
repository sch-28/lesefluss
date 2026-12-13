import type { CSSProperties, RefObject } from "react";
import { HIGHLIGHT_COLOR_STYLE, type HighlightColor } from "@/pages/reader/selection-toolbar";
import type { BookWords } from "@/pages/reader/use-saved-highlight";
import { queryHooks } from "@/services/db/hooks";
import type { Highlight } from "@/services/db/schema";
import type { PageRect } from "./page-content";
import type { PageText } from "./page-text";
import { type PageSelection, percentOf, usePageWords, wordAt } from "./page-text-layer";
import type { PageWord } from "./page-words";
import type { Point } from "./page-zoom";
import { rotatedRect } from "./rotated-renderer";

/** A saved highlight a tap opened: its book words, and whether all of them are on the page. */
export type OpenedHighlight = { id: string; words: BookWords; isWhole: boolean };

/** Where a fill is not enough (high contrast, e-ink), the four colours differ by their underline. */
const CUE: Record<HighlightColor, string> = {
	yellow: "solid",
	blue: "double",
	orange: "dashed",
	pink: "dotted",
};
const NONE: Highlight[] = [];

/** The book words a page word holds, both ends included; null where it is not linked to the book's text. */
function bookSpanOf(word: PageWord | undefined): BookWords | null {
	if (word?.book == null) return null;
	return { start: word.book, end: word.book + Math.max(1, word.nth.end - word.nth.start) - 1 };
}

const overlaps = (word: PageWord | undefined, start: number, end: number) => {
	const span = bookSpanOf(word);
	return !!span && span.start <= end && span.end >= start;
};
const covers = (word: PageWord | undefined, row: Highlight) =>
	overlaps(word, row.startWord, row.endWord);

/** The book words a run of a page's words holds; null where an end is not linked to the book's text. */
export function bookWordsOf(
	words: readonly PageWord[],
	start: number,
	end: number,
): BookWords | null {
	const first = bookSpanOf(words[start]);
	const last = bookSpanOf(words[end]);
	return first && last && last.end >= first.start ? { start: first.start, end: last.end } : null;
}

/** The selection a tap on a highlighted page word opens: the highlight's words on that page. */
export function openedAt(
	words: readonly PageWord[],
	page: number,
	word: number,
	rows: readonly Highlight[],
): PageSelection | null {
	const row = rows.find((h) => covers(words[word], h));
	if (!row) return null;
	const anchor = words.findIndex((w) => covers(w, row));
	const focus = words.length - 1 - [...words].reverse().findIndex((w) => covers(w, row));
	const isWhole =
		words.some((w) => overlaps(w, row.startWord, row.startWord)) &&
		words.some((w) => overlaps(w, row.endWord, row.endWord));
	const opened = { id: row.id, words: { start: row.startWord, end: row.endWord }, isWhole };
	return { page, anchor, focus, opened };
}

/** One box per line run of a highlight's words, so the gaps between them are filled as in text. */
function boxesOf(words: readonly PageWord[], rows: readonly Highlight[]) {
	const boxes: { rect: PageRect; color: HighlightColor }[] = [];
	let runOf: string | null = null;
	for (const word of words) {
		const row = rows.find((h) => covers(word, h));
		const isRun = !!row && row.id === runOf;
		runOf = row?.id ?? null;
		if (!row) continue;
		const color = (row.color in CUE ? row.color : "yellow") as HighlightColor;
		for (const rect of word.rects) {
			const last = boxes.at(-1);
			const isSameLine =
				isRun &&
				!!last &&
				Math.abs(last.rect.y - rect.y) < rect.height / 2 &&
				rect.x >= last.rect.x;
			if (!last || !isSameLine) {
				boxes.push({ rect: { ...rect }, color });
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

function PageHighlightsLayer({
	text,
	index,
	rows,
}: {
	text: PageText;
	index: number;
	rows: readonly Highlight[];
}) {
	const words = usePageWords(text, index);
	const boxes = words ? boxesOf(words, rows) : [];
	if (!boxes.length) return null;
	return (
		<div aria-hidden data-testid="page-highlights" className="pointer-events-none absolute inset-0">
			{boxes.map(({ rect, color }, i) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: a page's highlight boxes have no other identity
					key={i}
					data-testid="page-highlight"
					data-color={color}
					className="lf-page-highlight absolute"
					style={
						{
							...percentOf(rotatedRect(rect, text.rotation)),
							"--swatch": HIGHLIGHT_COLOR_STYLE[color],
							"--cue": CUE[color],
						} as CSSProperties
					}
				/>
			))}
		</div>
	);
}

/**
 * The book's highlights on a PDF's pages, made here or in the text view: drawn over their words,
 * and a tap on one opens it as a selection. Null without page text (a comic, a scan).
 */
export function usePageHighlights(
	text: PageText | null,
	host: RefObject<HTMLElement | null>,
	open: ((selection: PageSelection) => void) | null,
) {
	const { data: rows = NONE } = queryHooks.useHighlights(text?.bookId ?? "");
	if (!text) return null;
	return {
		tapAt(at: Point): boolean {
			const hit = open && rows.length ? wordAt(host.current, text, at) : null;
			const words = hit && text.words(hit.page);
			const selection = hit && words && openedAt(words, hit.page, hit.word, rows);
			if (selection) open?.(selection);
			return !!selection;
		},
		over: (index: number) =>
			rows.length > 0 && <PageHighlightsLayer text={text} index={index} rows={rows} />,
	};
}
