import type { GlossaryEntry } from "@/services/db/schema";
import { buildLabelRegex } from "./glossary-utils";

/** How far before the first word on screen a mention still belongs to the scene. */
const WORDS_BEFORE = 500;

export type BookWords = { readonly text: string; charOf(word: number): number };
export type WordRange = { first: number; last: number };

/** The scene around the words on screen, as text: a little of what was read before them, never from an earlier chapter. */
export function sceneText(words: BookWords, visible: WordRange, chapterStart: number): string {
	const first = Math.max(visible.first - WORDS_BEFORE, Math.min(chapterStart, visible.first), 0);
	return words.text.slice(words.charOf(first), words.charOf(visible.last + 1));
}

const isCapitalised = (word: string) => /^\p{Lu}/u.test(word);

/** The entries named in `text`, in the order of their first mention there. */
export function entriesInScene(text: string, entries: readonly GlossaryEntry[]): GlossaryEntry[] {
	const byLabel = new Map<string, GlossaryEntry[]>();
	for (const entry of entries) {
		const label = entry.label.trim();
		if (!label) continue;
		const key = label.toLowerCase();
		byLabel.set(key, [...(byLabel.get(key) ?? []), entry]);
	}
	if (byLabel.size === 0) return [];
	const found = new Set<GlossaryEntry>();
	// "rose" is not Rose.
	for (const [mention] of text.matchAll(buildLabelRegex([...byLabel.keys()], "gi")))
		for (const entry of byLabel.get(mention.toLowerCase()) ?? [])
			if (isCapitalised(mention) || !isCapitalised(entry.label.trim())) found.add(entry);
	return [...found];
}
