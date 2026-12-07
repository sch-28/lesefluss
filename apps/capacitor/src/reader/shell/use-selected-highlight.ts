import { wordPos } from "@lesefluss/core";
import { useEffect, useState } from "react";
import type { HighlightColor } from "@/pages/reader/selection-toolbar";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Highlight } from "@/services/db/schema";
import { randomHexId } from "@/utils/random-id";
import type { ShownSelection, WordSelection } from "../input/selection";
import type { BookModel } from "../model/book-model";

export function textOf({ text, wordChars }: BookModel, words: WordSelection): string {
	const end = words.end + 1 < wordChars.length ? wordChars[words.end + 1] : text.length;
	return text.slice(wordChars[words.start], end).trim();
}

/**
 * The saved highlight a selection shows, kept by its id once found, so a
 * handle dragged over it resizes that row when the drag lets go.
 */
export function useSelectedHighlight(book: Book, model: BookModel, selection: ShownSelection) {
	const { words, moving } = selection;
	const { data: highlights } = queryHooks.useHighlights(book.id);
	const add = queryHooks.useAddHighlight();
	const update = queryHooks.useUpdateHighlight();
	const remove = queryHooks.useDeleteHighlight();
	const exact = highlights?.find((h) => h.startWord === words.start && h.endWord === words.end);
	const [created, setCreated] = useState<Highlight | null>(null);
	const [pinnedId, setPinnedId] = useState<string | null>(null);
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
		if (moving || !savedId || rowStart === undefined) return;
		if (rowStart === words.start && rowEnd === words.end) return;
		update.mutate({
			id: savedId,
			bookId: book.id,
			data: {
				startWord: wordPos(words.start),
				endWord: wordPos(words.end),
				text: textOf(model, words) || null,
				updatedAt: Date.now(),
			},
		});
	}, [moving, words, savedId, rowStart, rowEnd]);

	const create = (color: HighlightColor) => {
		const now = Date.now();
		const row: Highlight = {
			id: randomHexId(),
			bookId: book.id,
			startWord: wordPos(words.start),
			startCharInWord: 0,
			endWord: wordPos(words.end),
			endCharInWord: 0,
			color,
			note: null,
			text: textOf(model, words) || null,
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
			update.mutate({ id: savedId, bookId: book.id, data: { color, updatedAt: Date.now() } });
		},
		saveNote(note: string | null) {
			const id = savedId ?? create("yellow");
			update.mutate({ id, bookId: book.id, data: { note: note || null, updatedAt: Date.now() } });
		},
		remove() {
			if (savedId) remove.mutate({ id: savedId, bookId: book.id });
		},
	};
}
