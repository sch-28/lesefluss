import type { PageRotation } from "@lesefluss/core";
import { useMemo, useRef } from "react";
import type { PageRenderer } from "./page-renderer";
import type { PageText } from "./page-text";
import type { PageWord } from "./page-words";
import { rotatedRect } from "./rotated-renderer";
import { bookSpanOf } from "./word-boxes";

/** The top of `word`'s first line on the page turned by `rotation`, null where the page does not hold it. */
export function wordTopOf(
	words: readonly PageWord[],
	word: number,
	rotation: PageRotation,
): number | null {
	for (const pageWord of words) {
		const span = bookSpanOf(pageWord);
		const rect = pageWord.rects[0];
		if (span && rect && span.start <= word && word <= span.end)
			return rotatedRect(rect, rotation).y;
	}
	return null;
}

/** A word's top as a fraction of its turned (and trimmed) page; null until `load(page)` has read its words. */
export type WordTops = {
	topOf(page: number, word: number): number | null;
	load(page: number): Promise<unknown>;
};

export function useWordTops(text: PageText | null, renderer?: PageRenderer | null): WordTops {
	const textRef = useRef(text);
	textRef.current = text;
	const rendererRef = useRef(renderer);
	rendererRef.current = renderer;
	return useMemo(
		() => ({
			topOf: (page, word) => {
				const words = textRef.current?.words(page);
				const top = words ? wordTopOf(words, word, textRef.current?.rotation ?? 0) : null;
				const crop = rendererRef.current?.cropOf?.(page);
				return top !== null && crop ? (top - crop.y) / crop.height : top;
			},
			load: (page) => textRef.current?.load(page) ?? Promise.resolve(),
		}),
		[],
	);
}
