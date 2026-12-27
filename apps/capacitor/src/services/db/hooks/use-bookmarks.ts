import type { WordPosition } from "@lesefluss/core";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { scheduleSyncPush } from "../../sync";
import { queries } from "../queries";
import type { Bookmark } from "../schema";
import { bookKeys } from "./query-keys";
import {
	commitRemovals,
	removeWithUndo,
	useHiddenRemovals,
	withoutHidden,
} from "./undoable-removal";

function useBookmarks(bookId: string) {
	const hidden = useHiddenRemovals();
	return useQuery({
		queryKey: bookKeys.bookmarks(bookId),
		queryFn: () => queries.getBookmarksByBook(bookId),
		enabled: !!bookId,
		select: useCallback((rows: Bookmark[]) => withoutHidden(rows, hidden), [hidden]),
	});
}

function refreshBookmarks(qc: QueryClient, bookId: string) {
	scheduleSyncPush();
	return qc.invalidateQueries({ queryKey: bookKeys.bookmarks(bookId) });
}

function useBookmarkMutation<T extends { bookId: string }, R>(mutationFn: (vars: T) => Promise<R>) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn,
		onSuccess: (_data, { bookId }) => refreshBookmarks(qc, bookId),
	});
}

function useAddBookmark() {
	return useBookmarkMutation(
		(vars: { bookId: string; word: WordPosition; label?: string | null }) =>
			queries.addBookmark(vars),
	);
}

function deleteBookmarks(qc: QueryClient, bookId: string, ids: readonly string[]) {
	// Read now: a closing page may get no further than the commit's first statement.
	const stored = queries
		.getBookmarksByBook(bookId)
		.then((rows) => rows.filter((b) => ids.includes(b.id)))
		.catch(() => []);
	removeWithUndo({
		kind: "bookmark",
		ids,
		message: ids.length === 1 ? "Bookmark deleted" : `${ids.length} bookmarks deleted`,
		commit: async () => {
			await Promise.all(ids.map((id) => queries.deleteBookmark(id)));
			await refreshBookmarks(qc, bookId);
		},
		restore: async () => {
			const deleted = await stored;
			if (deleted.length === 0) throw new Error("the deleted bookmarks were not read");
			const kept = new Set((await queries.getBookmarksByBook(bookId)).map((b) => b.word));
			for (const { word, label } of deleted)
				if (!kept.has(word)) await queries.addBookmark({ bookId, word, label });
			await refreshBookmarks(qc, bookId);
		},
	});
}

/** Adds a bookmark at `from`, or deletes those on screen with an Undo toast. */
function useToggleBookmark() {
	const qc = useQueryClient();
	return useBookmarkMutation(
		async ({ bookId, from, to }: { bookId: string; from: WordPosition; to: WordPosition }) => {
			// A bookmark that waits for its delete would count as one on screen.
			await commitRemovals();
			const onScreen = (await queries.getBookmarksByBook(bookId)).filter(
				(b) => b.word >= from && b.word <= to,
			);
			if (onScreen.length === 0) await queries.addBookmark({ bookId, word: from });
			else
				deleteBookmarks(
					qc,
					bookId,
					onScreen.map((b) => b.id),
				);
		},
	);
}

function useRenameBookmark() {
	return useBookmarkMutation((vars: { id: string; bookId: string; label: string | null }) =>
		queries.renameBookmark(vars.id, vars.label),
	);
}

/** Deletes a bookmark, with an Undo toast. */
function useDeleteBookmark() {
	const qc = useQueryClient();
	return ({ id, bookId }: { id: string; bookId: string }) => deleteBookmarks(qc, bookId, [id]);
}

export const bookmarkHooks = {
	useBookmarks,
	useAddBookmark,
	useToggleBookmark,
	useRenameBookmark,
	useDeleteBookmark,
};
