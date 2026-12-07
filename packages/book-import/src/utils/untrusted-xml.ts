/** A DOCTYPE or ENTITY declaration: never needed by the formats read here, and the way into entity expansion. */
export function declaresDoctypeOrEntity(xml: string): boolean {
	return /<!(?:DOCTYPE|ENTITY)/i.test(xml);
}

const SKIPPED = [
	["<!--", "-->"],
	["<![CDATA[", "]]>"],
	["<?", "?>"],
] as const;

/**
 * Refused before the DOM parser sees the file. One linear pass, so a hostile
 * file cannot make the check itself slow: true when tags nest past maxDepth or
 * a tag, comment, CDATA or PI never closes. A `<` inside a comment, CDATA or PI
 * is skipped, not read as a tag.
 */
export function nestsTooDeepOrUnclosed(xml: string, maxDepth: number): boolean {
	let depth = 0;
	let at = xml.indexOf("<");
	scan: while (at !== -1) {
		for (const [open, close] of SKIPPED) {
			if (!xml.startsWith(open, at)) continue;
			const end = xml.indexOf(close, at + open.length);
			if (end === -1) return true;
			at = xml.indexOf("<", end + close.length);
			continue scan;
		}
		let end = at + 1;
		let quote: string | null = null;
		for (; end < xml.length; end++) {
			const char = xml[end];
			if (quote) {
				if (char === quote) quote = null;
			} else if (char === '"' || char === "'") quote = char;
			else if (char === ">") break;
			else if (char === "<") return true;
		}
		if (end >= xml.length) return true;
		if (xml[at + 1] === "/") depth--;
		else if (xml[end - 1] !== "/" && ++depth > maxDepth) return true;
		at = xml.indexOf("<", end + 1);
	}
	return false;
}
