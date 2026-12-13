/** Text with the query's hits as `[start, end)` ranges into it. */
export type Marked = { text: string; matches: [number, number][] };

/** The longest query the search takes; longer input is cut, never sent whole. */
export const QUERY_MAX = 200;

export function normalizeQuery(raw: string): string {
	// SQLite reads a LIKE pattern as a C string: a NUL would cut it short and widen the match.
	return raw
		.slice(0, QUERY_MAX)
		.replace(/\p{Cc}/gu, " ")
		.trim();
}

/** A LIKE pattern that matches `query` literally anywhere, for `LIKE ? ESCAPE '\'`. */
export function likePattern(query: string): string {
	return `%${query.replace(/[\\%_]/g, "\\$&")}%`;
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function markMatches(text: string, query: string): Marked {
	if (!query) return { text, matches: [] };
	const matches: [number, number][] = [];
	for (const m of text.matchAll(new RegExp(literal(query), "giu"))) {
		matches.push([m.index, m.index + m[0].length]);
	}
	return { text, matches };
}

const LEAD = 40;

/** The text from a little before its first hit, so a row's truncation never hides the hit. */
export function excerpt(text: string, query: string): Marked {
	const flat = text.replace(/\s+/g, " ").trim();
	const first = markMatches(flat, query).matches[0];
	if (!first || first[0] <= LEAD) return markMatches(flat, query);
	const space = flat.lastIndexOf(" ", first[0] - LEAD);
	const cut = space > 0 ? space + 1 : first[0] - LEAD;
	return markMatches(`…${flat.slice(cut)}`, query);
}
