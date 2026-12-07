import { DEFAULT_PAGE_OPTIONS, type PageOptions, parsePageOptions } from "@lesefluss/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSyncContext } from "@/contexts/sync-context-value";
import { queryHooks } from "@/services/db/hooks";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { keepPageDirectionHint } from "@/services/db/queries/page-books";
import type { Book } from "@/services/db/schema";
import { log } from "@/utils/log";
import type { Direction } from "../pages/page-zoom";

export const pageOptionsOf = (book: Pick<Book, "pageOptions">): PageOptions =>
	parsePageOptions(book.pageOptions) ?? DEFAULT_PAGE_OPTIONS;

/** The book's synced page options and the reader's change to them, which never moves the position. */
export function usePageOptions(book: Book) {
	const { mutate } = queryHooks.useSetPageOptions();
	const options = pageOptionsOf(book);
	const change = (patch: Partial<PageOptions>) =>
		mutate({ id: book.id, options: { ...options, ...patch } });
	return { options, change };
}

/** Page options follow the book to other devices only through an account. */
export function useSyncsWithBook(): boolean {
	return useSyncContext().isLoggedIn;
}

/**
 * The file's own direction becomes the book's default the first time it opens
 * with nothing set: a device that got the book by sync has no import hint.
 */
export function useDirectionHint(book: Book, hint: Direction | undefined) {
	const queryClient = useQueryClient();
	const isUnset = !book.pageOptions && book.pageOptionsUpdatedAt === 0;
	useEffect(() => {
		if (!hint || !isUnset) return;
		keepPageDirectionHint(book.id, hint).then(
			() => queryClient.invalidateQueries({ queryKey: bookKeys.detail(book.id), exact: true }),
			(err) => log.warn("pages", "direction hint not kept:", err),
		);
	}, [book.id, hint, isUnset, queryClient]);
	return isUnset && hint ? hint : pageOptionsOf(book).direction;
}
