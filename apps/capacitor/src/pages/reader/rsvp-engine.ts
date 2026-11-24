/**
 * Pure utilities for the RSVP reader: word navigation, context slicing,
 * and token cleanup. No React, no DOM, no side effects.
 */

import type { WordEntry } from "@lesefluss/core";

/** How many surrounding words to show on each side of the focal word when paused. */
export const CONTEXT_PEEK_WORDS = 50;

/**
 * Strip everything except letters, apostrophes, and hyphens. Preserves casing.
 *
 * `\p{L}` rather than `a-zA-Z`: an ASCII-only class silently truncates any word
 * carrying a non-ASCII letter ("Bäume" -> "Bume", "café" -> "caf"), which breaks
 * dictionary lookup, glossary matching and in-book search for those words.
 * Combining marks are kept so decomposed input survives to be composed later.
 *
 * Typographic apostrophes fold to ASCII. Books mix ' and ’ freely, and glossary
 * entries are matched by exact label, so leaving both would file "don't" and
 * "don’t" as two different words. The dictionary API folds them the same way.
 */
export function stripPunct(raw: string): string {
	return raw.replace(/[’ʼ]/g, "'").replace(/[^\p{L}\p{M}'-]/gu, "");
}

/**
 * Find the start index of the "current" sentence, walking back one sentence
 * on repeat presses (idempotent pressing keeps stepping backward).
 */
export function sentenceStartIndex(words: WordEntry[], idx: number): number {
	let i = Math.max(0, idx - 1);
	while (i > 0) {
		if (/[.!?]$/.test(words[i - 1].word)) break;
		i--;
	}
	return i;
}

/** Start index of the next sentence (word after the next terminator). */
export function nextSentenceIndex(words: WordEntry[], idx: number): number {
	for (let i = idx; i < words.length - 1; i++) {
		if (/[.!?]$/.test(words[i].word)) return i + 1;
	}
	return words.length - 1;
}

export interface ContextWord {
	word: string;
	idx: number;
	breakBefore?: boolean;
}

/** Slice prev/next context windows around the focal word. */
export function sliceContext(
	words: WordEntry[],
	focalIdx: number,
): { prev: ContextWord[]; next: ContextWord[] } {
	const prevStart = Math.max(0, focalIdx - CONTEXT_PEEK_WORDS);
	return {
		prev: contextWords(words, prevStart, focalIdx),
		next: contextWords(words, focalIdx + 1, focalIdx + 1 + CONTEXT_PEEK_WORDS),
	};
}

const HEADING_MARKER = /^#{1,6}$/;

/** An old importer's `# ` heading marker is a word of its own; the readers hide it, and so does the context. */
function contextWords(words: readonly WordEntry[], from: number, to: number): ContextWord[] {
	const out: ContextWord[] = [];
	let carryBreak = false;
	for (let idx = from; idx < Math.min(to, words.length); idx++) {
		const w = words[idx];
		if (HEADING_MARKER.test(w.word) && (idx === 0 || w.breakBefore)) {
			carryBreak = idx > 0;
			continue;
		}
		out.push({ word: w.word, idx, breakBefore: w.breakBefore || carryBreak || undefined });
		carryBreak = false;
	}
	return out;
}

/**
 * Whether a rebuilt word list is the one already playing. A refetch hands over
 * a new index object for the same text, which must not move the reader.
 */
export function isSameWordStream(
	previous: readonly WordEntry[],
	next: readonly WordEntry[],
	anchor: number,
): boolean {
	if (previous.length !== next.length) return false;
	if (next.length === 0) return true;
	const at = Math.max(0, Math.min(next.length - 1, anchor));
	return previous[at].word === next[at].word && previous[at].byteOffset === next[at].byteOffset;
}
