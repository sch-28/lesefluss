import { SEARCH_KINDS, type SearchKind } from "@/services/search/library-search";
import { QUERY_MAX } from "@/services/search/marked";

export type LibrarySearchParams = { q?: string; kind?: SearchKind };

export function parseLibrarySearch(search: Record<string, unknown>): LibrarySearchParams {
	const out: LibrarySearchParams = {};
	if (typeof search.q === "string" && search.q !== "") out.q = search.q.slice(0, QUERY_MAX);
	if (SEARCH_KINDS.includes(search.kind as SearchKind)) out.kind = search.kind as SearchKind;
	return out;
}
