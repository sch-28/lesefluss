import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { cn } from "@lesefluss/ui/utils";
import { type RefObject, useEffect, useRef, useState } from "react";
import { copySelection } from "@/pages/reader/copy-selection";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import SelectionToolbar, { type HighlightColor } from "@/pages/reader/selection-toolbar";
import type { Book } from "@/services/db/schema";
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
	dictionary: { theme: string; onSearch(word: string): void };
}

/** The toolbar and the handles of the reader's own selection; a handle resizes a saved highlight on let-go. */
export function SelectionBar({
	book,
	model,
	selection,
	view,
	hostRef,
	dictionary,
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
	const marks = useSelectionMarks(view, hostRef, words, highlights, ref);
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
					step={savedId ? "styled" : "actions"}
					selectedColor={(savedRow?.color as HighlightColor | undefined) ?? null}
					isSingleWord={words.start === words.end}
					onHighlight={() => void (savedId ?? saved.create("yellow"))}
					onCopy={thenDone(() => void copySelection(textOf(model, words)))}
					onColorChange={saved.recolor}
					onNote={() => setNote(savedRow?.note ?? "")}
					onLookup={() => setLookup(textOf(model, words).replace(/[^\p{L}\p{N}'’-]/gu, ""))}
					onAddToGlossary={() => addToGlossary(textOf(model, words))}
					onDelete={thenDone(saved.remove)}
					onComment={onComment && thenDone(() => onComment(passage))}
					onShare={
						onShare &&
						savedRow &&
						thenDone(() => onShare({ highlight: savedRow, text: passage.snippet }))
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
				theme={dictionary.theme}
			/>
			<Drawer open={note !== null} onOpenChange={(open) => !open && saveNote()}>
				<DrawerContent>
					<DrawerHeader className="flex flex-row items-center justify-between gap-2">
						<DrawerTitle className="flex-1">Note</DrawerTitle>
						<DrawerDescription className="sr-only">A note on the selected text</DrawerDescription>
						<Button variant="ghost" size="sm" onClick={saveNote}>
							Done
						</Button>
					</DrawerHeader>
					<div className="px-5 pb-6">
						<textarea
							// biome-ignore lint/a11y/noAutofocus: the note sheet opens to type the note
							autoFocus
							value={note ?? ""}
							onChange={(e) => setNote(e.target.value)}
							placeholder="Add a note to this highlight…"
							aria-label="Note"
							rows={4}
							className="min-h-24 w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring/50"
						/>
					</div>
				</DrawerContent>
			</Drawer>
		</>
	);
}
