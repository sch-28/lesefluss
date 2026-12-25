/** Longer selections are a passage, not a word or a name: the drawer only translates or searches them. */
export const MAX_LOOKUP_WORDS = 6;

/** A selection as the lookup drawer takes it: one line, without the punctuation around its ends (unless that is all of it). */
export function lookupText(selected: string): string {
	const line = selected.replace(/\s+/g, " ").trim();
	return line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || line;
}

export function wordCount(text: string): number {
	return text ? text.split(" ").length : 0;
}

/** The device's language, the one a reader wants a translation into. */
function deviceLanguage(): string {
	const primary = globalThis.navigator?.language?.split("-")[0]?.toLowerCase() ?? "";
	return /^[a-z]{2,3}$/.test(primary) ? primary : "en";
}

export function translateUrl(text: string, target = deviceLanguage()): string {
	return `https://translate.google.com/?sl=auto&tl=${target}&text=${encodeURIComponent(text)}&op=translate`;
}

export function webSearchUrl(text: string): string {
	return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}
