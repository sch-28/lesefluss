import { type Mark, textOffset } from "@lesefluss/core";
import type { LinkRange } from "../../services/db/schema";
import { bareUrlLinks } from "./bare-urls";

const wordEnd = (text: string, from: number) => {
	const gap = text.slice(from).search(/\s/);
	return gap < 0 ? text.length : from + gap;
};

/**
 * The links the 2.x reader showed: the stored word ranges, whole words, and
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
	return [...marks, ...bareUrlLinks(text, marks)];
}
