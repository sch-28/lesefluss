import type { DictionaryRow } from "../db/schema";

/** The online Wiktionary's id in the order; never an imported dictionary's (those are UUIDs). */
export const WIKTIONARY_ID = "wiktionary";

export type LookupSource =
	| { kind: "wiktionary"; id: typeof WIKTIONARY_ID; enabled: boolean }
	| { kind: "imported"; id: string; enabled: boolean; dictionary: DictionaryRow };

export type LookupOrder = { order: string; wiktionaryEnabled: boolean };

export const DEFAULT_LOOKUP_ORDER: LookupOrder = { order: "", wiktionaryEnabled: true };

const parseOrder = (order: string) => order.split(" ").filter(Boolean);

export const serializeOrder = (sources: readonly LookupSource[]) =>
	sources.map((s) => s.id).join(" ");

/**
 * Wiktionary and the ready dictionaries in the user's order. A dictionary the
 * stored order does not name yet (just added) goes right above Wiktionary,
 * in the order it was added; ids of removed dictionaries drop out.
 */
export function orderedSources(
	dictionaries: readonly DictionaryRow[],
	{ order, wiktionaryEnabled }: LookupOrder,
): LookupSource[] {
	const byId = new Map<string, LookupSource>();
	for (const dictionary of dictionaries) {
		if (dictionary.status !== "ready") continue;
		byId.set(dictionary.id, {
			kind: "imported",
			id: dictionary.id,
			enabled: dictionary.enabled,
			dictionary,
		});
	}
	const wiktionary: LookupSource = {
		kind: "wiktionary",
		id: WIKTIONARY_ID,
		enabled: wiktionaryEnabled,
	};
	byId.set(WIKTIONARY_ID, wiktionary);

	const placed = new Set<string>();
	const named: LookupSource[] = [];
	for (const id of parseOrder(order)) {
		const source = byId.get(id);
		if (!source || placed.has(id)) continue;
		placed.add(id);
		named.push(source);
	}
	const unnamed = [...byId.values()].filter((s) => s.kind === "imported" && !placed.has(s.id));
	if (!placed.has(WIKTIONARY_ID)) return [...named, ...unnamed, wiktionary];
	const at = named.indexOf(wiktionary);
	return [...named.slice(0, at), ...unnamed, ...named.slice(at)];
}

/** `id` moved to `to` (clamped), the others keeping their order. */
export function moveSource(
	sources: readonly LookupSource[],
	id: string,
	to: number,
): LookupSource[] {
	const from = sources.findIndex((s) => s.id === id);
	if (from < 0) return [...sources];
	const next = [...sources];
	const [moved] = next.splice(from, 1);
	if (moved) next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
	return next;
}

export const primaryLang = (lang: string | null | undefined) =>
	lang?.trim().toLowerCase().split(/[-_ ]/)[0] || null;

/**
 * The enabled sources in the order the lookup drawer shows them: those in the
 * book's language, set to Any, or Wiktionary (which follows the book's language)
 * first, then the rest, each group in the user's order.
 */
export function sourcesForBook(
	sources: readonly LookupSource[],
	bookLang: string | null | undefined,
): LookupSource[] {
	const lang = primaryLang(bookLang);
	const enabled = sources.filter((s) => s.enabled);
	const matches = (s: LookupSource) =>
		!lang ||
		s.kind === "wiktionary" ||
		!s.dictionary.sourceLang ||
		s.dictionary.sourceLang === lang;
	return [...enabled.filter(matches), ...enabled.filter((s) => !matches(s))];
}

/** What a lookup asks, in the Dictionaries row: "2 offline · Wiktionary · Wikipedia". */
export function lookupSummary(
	sources: readonly LookupSource[] | undefined,
	wikipediaEnabled: boolean,
): string {
	if (!sources) return "Look up words while reading";
	const offline = sources.filter((s) => s.kind === "imported" && s.enabled).length;
	const parts = [
		offline > 0 && `${offline} offline`,
		sources.some((s) => s.kind === "wiktionary" && s.enabled) && "Wiktionary",
		wikipediaEnabled && "Wikipedia",
	].filter((part): part is string => !!part);
	return parts.length > 0 ? parts.join(" · ") : "All off";
}
