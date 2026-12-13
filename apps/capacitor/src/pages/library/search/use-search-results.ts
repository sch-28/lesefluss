import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { type SearchGroup, searchLibrary } from "@/services/search/library-search";
import { normalizeQuery } from "@/services/search/marked";

/** Under the books key, so any book write refetches it. */
export const searchKey = (query: string) => [...bookKeys.all, "search", query] as const;

/**
 * The hits for `query`, which the caller debounces. Results are cached per query, so an
 * older query's answer that lands late never replaces the newer one; while a new query
 * runs the previous hits stay (`isStale`) instead of the list collapsing.
 */
export function useSearchResults(query: string): {
	groups: readonly SearchGroup[] | null;
	isStale: boolean;
} {
	const normalized = normalizeQuery(query);
	const result = useQuery({
		queryKey: searchKey(normalized),
		queryFn: ({ signal }) => searchLibrary(normalized, signal),
		enabled: normalized !== "",
		placeholderData: keepPreviousData,
		staleTime: 0,
	});
	if (normalized === "") return { groups: [], isStale: false };
	return { groups: result.data ?? null, isStale: result.isPlaceholderData };
}
