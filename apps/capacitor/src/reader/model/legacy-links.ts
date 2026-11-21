import { type Mark, textOffset } from "@lesefluss/core";
import type { LinkRange } from "../../services/db/schema";

/** The legacy reader's bare URL, trimmed of trailing punctuation as `useLinkDecorations` trims it. */
const BARE_URL = /(?<!\S)https?:\/\/\S+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}>'"]+$/;

const wordEnd = (text: string, from: number) => {
	const gap = text.slice(from).search(/\s/);
	return gap < 0 ? text.length : from + gap;
};

/**
 * The links the legacy reader shows: the stored word ranges, whole words, and
 * every bare http(s) URL in the text that no stored link overlaps.
 */
export function legacyLinks(
	text: string,
	wordChars: Int32Array,
	stored: readonly LinkRange[],
): Mark[] {
	const marks: Mark[] = stored
		.filter(
			(l) =>
				/^https?:\/\//i.test(l.href) &&
				l.startWord >= 0 &&
				l.startWord <= l.endWord &&
				l.endWord < wordChars.length,
		)
		.map((l) => ({
			type: "link",
			href: l.href,
			start: textOffset(wordChars[l.startWord]),
			end: textOffset(wordEnd(text, wordChars[l.endWord])),
		}));
	const storedCount = marks.length;
	for (const m of text.matchAll(BARE_URL)) {
		const url = m[0].replace(TRAILING_PUNCT, "");
		const start = m.index;
		const end = start + url.length;
		if (url.length <= "https://".length) continue;
		if (marks.slice(0, storedCount).some((l) => l.start < end && start < l.end)) continue;
		marks.push({ type: "link", href: url, start: textOffset(start), end: textOffset(end) });
	}
	return marks;
}
