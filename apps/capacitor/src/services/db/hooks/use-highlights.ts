import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { randomHexId } from "../../../utils/random-id";
import { scheduleSyncPush } from "../../sync";
import { serverNow } from "../../sync/server-clock";
import { queries } from "../queries";
import type { Highlight } from "../schema";
import { bookKeys } from "./query-keys";
import {
	commitRemovals,
	removeWithUndo,
	useHiddenRemovals,
	withoutHidden,
} from "./undoable-removal";

// ─── Queries ─────────────────────────────────────────────────────────────────

/**
 * All highlights for a book, ordered by start_offset.
 * Enabled only when `bookId` is non-empty.
 */
function useHighlights(bookId: string) {
	const hidden = useHiddenRemovals();
	return useQuery({
		queryKey: bookKeys.highlights(bookId),
		queryFn: () => queries.getHighlightsByBook(bookId),
		enabled: !!bookId,
		select: useCallback((rows: Highlight[]) => withoutHidden(rows, hidden), [hidden]),
	});
}

function useHighlightCounts(enabled: boolean) {
	return useQuery({
		queryKey: bookKeys.highlightCounts,
		queryFn: async () => {
			await commitRemovals();
			return queries.countHighlightsByBook();
		},
		enabled,
	});
}

// ─── Mutations ───────────────────────────────────────────────────────────────
// Each onSuccess returns the invalidation promise: react-query then awaits the
// refetch before a caller's own onSuccess runs, so a "saved" or "removed" toast
// never shows while the paragraph still renders the old highlight.

function useAddHighlight() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: queries.addHighlight,
		onSuccess: (_data, highlight) => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: bookKeys.highlights(highlight.bookId) });
		},
	});
}

function useUpdateHighlight() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (vars: {
			id: string;
			bookId: string;
			data: Parameters<typeof queries.updateHighlight>[1];
		}) => queries.updateHighlight(vars.id, vars.data),
		onSuccess: (_data, { bookId }) => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: bookKeys.highlights(bookId) });
		},
	});
}

/** Deletes a highlight with its note, with an Undo toast. */
function useDeleteHighlight() {
	const qc = useQueryClient();
	return ({ id, bookId, hasNote }: { id: string; bookId: string; hasNote: boolean }) => {
		let deleted: Highlight | undefined;
		// At once: a highlight's delete leaves no tombstone, so a pull before the push brings it back.
		const refresh = () => {
			scheduleSyncPush(0);
			return qc.invalidateQueries({ queryKey: bookKeys.highlights(bookId) });
		};
		removeWithUndo({
			ids: [id],
			message: hasNote ? "Highlight and note deleted" : "Highlight deleted",
			commit: async () => {
				const row = (await queries.getHighlightsByBook(bookId)).find((h) => h.id === id);
				await queries.deleteHighlight(id);
				deleted = row;
				await refresh();
			},
			restore: async () => {
				if (!deleted) return;
				await queries.addHighlight({ ...deleted, id: randomHexId(), updatedAt: serverNow() });
				await refresh();
			},
		});
	};
}

// ─── Exported object ─────────────────────────────────────────────────────────

export const highlightHooks = {
	useHighlights,
	useHighlightCounts,
	useAddHighlight,
	useUpdateHighlight,
	useDeleteHighlight,
};
