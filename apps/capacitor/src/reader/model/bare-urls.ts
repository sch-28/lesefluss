import { type Mark, textOffset } from "@lesefluss/core";

/** The classic reader's bare URL, trimmed of trailing punctuation as it trimmed it; one right after "(", "[" or "<" counts too. */
const BARE_URL = /(?<![^\s([<])https?:\/\/\S+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}>'"]+$/;
const LINK_TYPES = new Set<Mark["type"]>(["link", "internalLink", "footnoteRef"]);

/**
 * A link mark over every bare http(s) URL in the text that no link of `marks`
 * overlaps, so a URL the book already links is never wrapped twice. Marks only:
 * the text, and with it every word index, stays as it is.
 */
export function bareUrlLinks(text: string, marks: readonly Mark[]): Mark[] {
	const links = marks.filter((m) => LINK_TYPES.has(m.type));
	const found: Mark[] = [];
	for (const m of text.matchAll(BARE_URL)) {
		const url = m[0].replace(TRAILING_PUNCT, "");
		const start = m.index;
		const end = start + url.length;
		if (url.length <= "https://".length) continue;
		if (links.some((l) => l.start < end && start < l.end)) continue;
		found.push({ type: "link", href: url, start: textOffset(start), end: textOffset(end) });
	}
	return found;
}
