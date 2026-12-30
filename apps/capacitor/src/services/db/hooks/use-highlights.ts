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
		// Read now: a closing page may get no further than the commit's first statement.
		const stored = queries
			.getHighlightsByBook(bookId)
			.then((rows) => rows.find((h) => h.id === id))
			.catch(() => undefined);
		// At once: a highlight's delete leaves no tombstone, so a pull before the push brings it back.
		const refresh = () => {
			scheduleSyncPush(0);
			return qc.invalidateQueries({ queryKey: bookKeys.highlights(bookId) });
		};
		removeWithUndo({
			kind: "highlight",
			ids: [id],
			message: hasNote ? "Highlight and note deleted" : "Highlight deleted",
			commit: async () => {
				await queries.deleteHighlight(id);
				await refresh();
			},
			restore: async () => {
				const deleted = await stored;
				if (!deleted) throw new Error("the deleted highlight was not read");
				const kept = await queries.getHighlightsByBook(bookId);
				if (kept.some((h) => h.id === id)) return;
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
