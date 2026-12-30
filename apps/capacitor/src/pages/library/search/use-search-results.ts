import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { bookKeys, textIndexKeys } from "@/services/db/hooks/query-keys";
import { commitRemovals } from "@/services/db/hooks/undoable-removal";
import { type SearchGroup, searchLibrary } from "@/services/search/library-search";
import { normalizeQuery } from "@/services/search/marked";
import { type TextIndexCoverage, textIndex } from "@/services/search/text-index";
import { searchText } from "@/services/search/text-search";

/** Under the books key, so any book write refetches it. */
export const searchKey = (query: string) => [...bookKeys.all, "search", query] as const;
export const textSearchKey = (query: string) => [...bookKeys.all, "search-text", query] as const;

export type TextSearchState = { failed: boolean; retry: () => void };

/**
 * The hits for `query`, which the caller debounces. Results are cached per query, so an
 * older query's answer that lands late never replaces the newer one; while a new query
 * runs the previous hits stay (`isStale`) instead of the list collapsing. Book text is
 * its own query: when it fails the other kinds still show, and `text.retry` runs it again.
 */
export function useSearchResults(query: string): {
	groups: readonly SearchGroup[] | null;
	isStale: boolean;
	text: TextSearchState;
} {
	const normalized = normalizeQuery(query);
	const enabled = normalized !== "";
	const like = useQuery({
		queryKey: searchKey(normalized),
		queryFn: async ({ signal }) => {
			await commitRemovals();
			return searchLibrary(normalized, signal);
		},
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 0,
	});
	const text = useQuery({
		queryKey: textSearchKey(normalized),
		queryFn: ({ signal }) => searchText(normalized, signal),
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 0,
	});
	const textState = { failed: text.isError, retry: () => void text.refetch() };
	if (!enabled) return { groups: [], isStale: false, text: textState };
	const textGroup = text.isError ? null : text.data;
	if (like.data === undefined) return { groups: null, isStale: false, text: textState };
	// The other kinds show while book text is still searched, unless they found nothing yet to show.
	if (textGroup === undefined)
		return like.data.length
			? { groups: like.data, isStale: true, text: textState }
			: { groups: null, isStale: false, text: textState };
	const groups = textGroup ? [...like.data] : like.data;
	if (textGroup) groups.splice(groups[0]?.kind === "book" ? 1 : 0, 0, textGroup);
	return {
		groups,
		isStale: like.isPlaceholderData || (!text.isError && text.isPlaceholderData),
		text: textState,
	};
}

/** Whether book text is searchable here, kept current while the index builds. */
export function useTextCoverage(): TextIndexCoverage | undefined {
	const queryClient = useQueryClient();
	const { data } = useQuery({
		queryKey: textIndexKeys.coverage,
		queryFn: () => textIndex.coverage(),
		staleTime: 0,
	});
	useEffect(
		() =>
			textIndex.subscribe(() => {
				void queryClient.invalidateQueries({ queryKey: textIndexKeys.coverage });
			}),
		[queryClient],
	);
	return data;
}
