import { wordPos } from "@lesefluss/core";
import { useEffect, useState } from "react";
import type { HighlightColor } from "@/pages/reader/selection-toolbar";
import { queryHooks } from "@/services/db/hooks";
import type { Highlight } from "@/services/db/schema";
import { randomHexId } from "@/utils/random-id";

/** A run of the book's words, both ends included. */
export type BookWords = { start: number; end: number };

/**
 * The saved highlight a selection of the book's words shows, kept by its id once found (or from
 * `openedId`, a highlight opened by a tap), so a handle dragged over it resizes that row when the
 * drag lets go. `words` is null where the selection is no run of the book's words: nothing saves.
 */
export function useSavedHighlight(
	bookId: string,
	words: BookWords | null,
	{
		moving,
		openedId = null,
		textOf,
	}: { moving: boolean; openedId?: string | null; textOf: (words: BookWords) => string },
) {
	const { data: highlights } = queryHooks.useHighlights(bookId);
	const add = queryHooks.useAddHighlight();
	const update = queryHooks.useUpdateHighlight();
	const remove = queryHooks.useDeleteHighlight();
	const exact =
		words && highlights?.find((h) => h.startWord === words.start && h.endWord === words.end);
	const [created, setCreated] = useState<Highlight | null>(null);
	const [pinnedId, setPinnedId] = useState<string | null>(openedId);
	const savedId = pinnedId ?? created?.id ?? exact?.id ?? null;
	// A refetch that misses the row still leaves Share: a share syncs the row by its id first.
	const stored = (add.isSuccess && created) || undefined;
	const savedRow = highlights?.find((h) => h.id === savedId) ?? stored;

	// A drag that only passes over a highlight's words must not take that highlight along.
	useEffect(() => {
		if (savedId && !pinnedId && !moving) setPinnedId(savedId);
	}, [savedId, pinnedId, moving]);

	const rowStart = savedRow?.startWord;
	const rowEnd = savedRow?.endWord;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a resize is written once per let-go, not per mutation object
	useEffect(() => {
		if (moving || !words || !savedId || rowStart === undefined) return;
		if (rowStart === words.start && rowEnd === words.end) return;
		update.mutate({
			id: savedId,
			bookId,
			data: {
				startWord: wordPos(words.start),
				endWord: wordPos(words.end),
				text: textOf(words) || null,
				updatedAt: Date.now(),
			},
		});
	}, [moving, words?.start, words?.end, savedId, rowStart, rowEnd]);

	const create = (color: HighlightColor): string | null => {
		if (!words) return null;
		const now = Date.now();
		const row: Highlight = {
			id: randomHexId(),
			bookId,
			startWord: wordPos(words.start),
			startCharInWord: 0,
			endWord: wordPos(words.end),
			endCharInWord: 0,
			color,
			note: null,
			text: textOf(words) || null,
			createdAt: now,
			updatedAt: now,
		};
		setCreated(row);
		add.mutate(row);
		return row.id;
	};
	return {
		highlights,
		savedId,
		savedRow,
		create,
		recolor(color: HighlightColor) {
			if (!savedId) return void create(color);
			update.mutate({ id: savedId, bookId, data: { color, updatedAt: Date.now() } });
		},
		saveNote(note: string | null) {
			const id = savedId ?? create("yellow");
			if (!id) return;
			update.mutate({ id, bookId, data: { note: note || null, updatedAt: Date.now() } });
		},
		remove() {
			if (savedId) remove({ id: savedId, bookId, hasNote: !!savedRow?.note });
		},
	};
}
