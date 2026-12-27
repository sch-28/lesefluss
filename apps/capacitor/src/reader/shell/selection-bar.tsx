import { cn } from "@lesefluss/ui/utils";
import { type RefObject, useEffect, useRef, useState } from "react";
import { copySelection } from "@/pages/reader/copy-selection";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import { HighlightNoteDrawer } from "@/pages/reader/highlight-note-drawer";
import { lookupText } from "@/pages/reader/lookup-text";
import SelectionToolbar, { type HighlightColor } from "@/pages/reader/selection-toolbar";
import type { Book, Highlight } from "@/services/db/schema";
import type { ShownSelection } from "../input/selection";
import type { BookModel } from "../model/book-model";
import type { SelectionDiscussion } from "./reader-discussion-sheets";
import { type MarksView, useSelectionMarks } from "./selection-marks";
import { textOf, useSelectedHighlight } from "./use-selected-highlight";

interface SelectionBarProps extends SelectionDiscussion {
	book: Book;
	model: BookModel;
	selection: ShownSelection;
	view: MarksView;
	hostRef: RefObject<HTMLElement | null>;
	onAddToGlossary(snippet: string): void;
	/** What the looked-up word's dictionary needs to offer search in book. */
	dictionary: { onSearch(word: string): void };
	/** With `onBuddyRead` while the book is in a buddy read: the sheet offers that share too. */
	onShareCard?(highlight: Highlight, onBuddyRead?: () => void): void;
}

/** The toolbar and the handles of the reader's own selection; a handle resizes a saved highlight on let-go. */
export function SelectionBar({
	book,
	model,
	selection,
	view,
	hostRef,
	dictionary,
	onShareCard,
	...on
}: SelectionBarProps) {
	const { onComment, onShare } = on;
	const onDone = view.input.clearSelection;
	const { words } = selection;
	const saved = useSelectedHighlight(book, model, selection);
	const { savedId, savedRow, highlights } = saved;
	const [lookup, setLookup] = useState<string | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const thenDone = (action: () => void) => () => {
		action();
		onDone();
	};
	const passage = { startWord: words.start, endWord: words.end, snippet: textOf(model, words) };
	const addToGlossary = (snippet: string) => {
		setLookup(null);
		on.onAddToGlossary(snippet);
		onDone();
	};
	const search = (word: string) => {
		setLookup(null);
		onDone();
		dictionary.onSearch(word);
	};
	const ref = useRef<HTMLDivElement>(null);
	const drawerOpen = lookup !== null || note !== null;
	const step = savedId ? "styled" : "actions";
	const marks = useSelectionMarks(
		view,
		hostRef,
		words,
		highlights,
		ref,
		// Share comes in with the saved row, a moment after the step, and widens the bar.
		`${step} ${savedRow !== undefined}`,
	);
	const keepRef = useRef(false);
	keepRef.current = drawerOpen || selection.moving;

	// A selection scrolled, turned or jumped off the screen takes its bar with it.
	useEffect(
		() =>
			view.onMoved(() => {
				if (!keepRef.current && !marks.isOnScreen()) onDone();
			}),
		[view, marks.isOnScreen, onDone],
	);

	const saveNote = () => {
		saved.saveNote(note);
		setNote(null);
	};

	return (
		<>
			{/* While an end moves, the word under the finger is hit-tested through the handles and the toolbar. */}
			<div
				data-selection-bar
				className={cn(drawerOpen && "invisible", selection.moving && "pointer-events-none")}
			>
				<SelectionToolbar
					ref={ref}
					step={step}
					selectedColor={(savedRow?.color as HighlightColor | undefined) ?? null}
					onHighlight={() => void (savedId ?? saved.create("yellow"))}
					onCopy={thenDone(() => void copySelection(textOf(model, words)))}
					onColorChange={saved.recolor}
					onNote={() => setNote(savedRow?.note ?? "")}
					onLookup={() => setLookup(lookupText(textOf(model, words)) || null)}
					onAddToGlossary={() => addToGlossary(textOf(model, words))}
					onDelete={thenDone(saved.remove)}
					onComment={onComment && thenDone(() => onComment(passage))}
					onShareCard={
						onShareCard &&
						savedRow &&
						thenDone(() =>
							onShareCard(
								savedRow,
								onShare && (() => onShare({ highlight: savedRow, text: passage.snippet })),
							),
						)
					}
					onShare={
						!onShareCard && onShare && savedRow
							? thenDone(() => onShare({ highlight: savedRow, text: passage.snippet }))
							: undefined
					}
				/>
				{marks.handles}
			</div>
			<DictionaryModal
				word={lookup}
				lang={book.language}
				onClose={() => setLookup(null)}
				onAddToGlossary={addToGlossary}
				onSearch={search}
			/>
			<HighlightNoteDrawer note={note} onChange={setNote} onSave={saveNote} />
		</>
	);
}
