import { languageOptions } from "../../utils/language-label";

let byName: Map<string, string> | null = null;

/** English one-word language names, lower case, to their code. Native names are left out:
 *  "Wörterbuch Englisch-Deutsch" names its target language first in the native form. */
function namesToCodes(): Map<string, string> {
	if (byName) return byName;
	byName = new Map();
	for (const option of languageOptions()) {
		const key = option.name.toLowerCase();
		// Short names ("Ga", "Ido") would match ordinary words in a title.
		if (key.length >= 4 && /^\p{L}+$/u.test(key) && !byName.has(key)) byName.set(key, option.code);
	}
	return byName;
}

/**
 * The first language a dictionary's name names in English, so "English–German"
 * is looked up for English books first; null for Any.
 */
export function languageFromName(name: string): string | null {
	const names = namesToCodes();
	for (const word of name.toLowerCase().match(/\p{L}+/gu) ?? []) {
		const code = names.get(word);
		if (code) return code;
	}
	return null;
}
