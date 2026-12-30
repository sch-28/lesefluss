import type { WordIndex } from "@lesefluss/core";
import { log } from "../utils/log";
import { queries } from "./db/queries";
import type { Highlight } from "./db/schema";

type Anchors = Pick<Highlight, "startWord" | "startCharInWord" | "endWord" | "endCharInWord">;

/** A highlight's words as the book has them; the reader stores the same slice when it saves one. */
export function highlightTextFrom(index: WordIndex, h: Anchors): string | null {
	if (index.wordCount === 0 || h.startWord >= index.wordCount) return null;
	const end = Math.min(h.endWord, index.wordCount - 1);
	const from = index.charOf(h.startWord) + h.startCharInWord;
	const to = h.endCharInWord > 0 ? index.charOf(end) + h.endCharInWord : index.charOf(end + 1);
	return index.text.slice(from, to).trim() || null;
}

/** The highlight's text, taken from the local book when the row predates the text column. */
export async function resolveHighlightText(h: Highlight): Promise<string | null> {
	if (h.text) return h.text;
	const index = await queries.loadBookWordIndex(h.bookId).catch(() => null);
	return index ? highlightTextFrom(index, h) : null;
}

/** Rows whose text could not be found stay null; they are tried once per app run, not on every push. */
const tried = new Set<string>();

/**
 * Fills the text of highlights saved before the column existed, so the push
 * carries it: shares are refused for a highlight without text. The row keeps
 * its `updatedAt`; the server keeps a pushed text over its null either way.
 */
export async function fillMissingHighlightTexts(rows: readonly Highlight[]): Promise<number> {
	const byBook = new Map<string, Highlight[]>();
	for (const h of rows) {
		if (h.text || tried.has(h.id)) continue;
		tried.add(h.id);
		byBook.set(h.bookId, [...(byBook.get(h.bookId) ?? []), h]);
	}
	let filled = 0;
	for (const [bookId, missing] of byBook) {
		const index = await queries.loadBookWordIndex(bookId).catch((err) => {
			log.warn("sync", `highlight text fill skipped ${bookId}:`, err);
			return null;
		});
		if (!index) continue;
		for (const h of missing) {
			const text = highlightTextFrom(index, h);
			if (!text) continue;
			await queries.updateHighlight(h.id, { text });
			filled++;
		}
	}
	return filled;
}
