import { type BookReader, BookReadersAnswerSchema } from "@lesefluss/core";
import { useQuery } from "@tanstack/react-query";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { socialKeys } from "../db/hooks/query-keys";

/** Who reads this own book's file from the user, and which of her connections each one reaches. */
export async function fetchBookReaders(bookId: string): Promise<BookReader[]> {
	try {
		const res = await authedFetch(`/api/sync/books/${encodeURIComponent(bookId)}/readers`);
		return BookReadersAnswerSchema.parse(await res.json()).readers;
	} catch (err) {
		// Not on the server yet (never synced): no friend can hold a copy of it.
		if (err instanceof AuthedFetchError && err.status === 404) return [];
		throw err;
	}
}

/** Asked afresh each time the move sheet opens: a friend may have taken a copy meanwhile. */
export function useBookReaders(bookId: string, enabled: boolean) {
	return useQuery({
		queryKey: socialKeys.bookReaders(bookId),
		queryFn: () => fetchBookReaders(bookId),
		enabled,
		staleTime: 0,
		gcTime: 60_000,
		retry: 1,
	});
}
