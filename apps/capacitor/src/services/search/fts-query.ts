import { normalizeQuery } from "./marked";

export const MAX_QUERY_TOKENS = 12;

const CONTROL = /\p{Cc}/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** The words of a query as typed: split on whitespace, at most 12, each with a letter or digit. */
export function queryTokens(raw: string): string[] {
	return normalizeQuery(raw.replace(CONTROL, " "))
		.split(/\s+/)
		.filter((token) => WORD_CHAR.test(token))
		.slice(0, MAX_QUERY_TOKENS);
}

/**
 * An FTS5 expression that finds every word of the query, the last one as a
 * prefix. Each word is an FTS5 string, so operators, quotes, brackets and
 * column filters in the query are searched as text and never parsed; null
 * when the query has no word to search.
 */
export function ftsMatch(raw: string): string | null {
	const tokens = queryTokens(raw);
	if (tokens.length === 0) return null;
	const last = tokens.length - 1;
	return tokens
		.map((token, i) => `"${token.replace(/"/g, '""')}"${i === last ? "*" : ""}`)
		.join(" ");
}
