import { wordPos } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import SelectionToolbar, { type HighlightColor } from "@/pages/reader/selection-toolbar";
import { computeToolbarPosition } from "@/pages/reader/toolbar-position";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { randomHexId } from "@/utils/random-id";
import type { WordSelection } from "../input/selection";
import type { WordSpan } from "../layouts/layout";
import type { BookModel } from "../model/book-model";

interface SelectionBarProps {
	book: Book;
	model: BookModel;
	words: WordSelection;
	rectsFor(span: WordSpan): DOMRect[];
	onHold(held: boolean): void;
	onDone(): void;
	onAddToGlossary(snippet: string): void;
}

function textOf({ text, wordChars }: BookModel, words: WordSelection): string {
	const end = words.end + 1 < wordChars.length ? wordChars[words.end + 1] : text.length;
	return text.slice(wordChars[words.start], end).trim();
}

/** The selection toolbar over the reader's real DOM selection; the words are already snapped. */
export function SelectionBar({ book, model, words, rectsFor, ...on }: SelectionBarProps) {
	const { onHold, onDone } = on;
	const { data: highlights } = queryHooks.useHighlights(book.id);
	const add = queryHooks.useAddHighlight();
	const update = queryHooks.useUpdateHighlight();
	const remove = queryHooks.useDeleteHighlight();
	const existing = highlights?.find((h) => h.startWord === words.start && h.endWord === words.end);
	const [createdId, setCreatedId] = useState<string | null>(null);
	const savedId = existing?.id ?? createdId;
	const [lookup, setLookup] = useState<string | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const addToGlossary = (snippet: string) => {
		setLookup(null);
		on.onAddToGlossary(snippet);
		onDone();
	};
	const ref = useRef<HTMLDivElement>(null);
	const drawerOpen = lookup !== null || note !== null;

	useEffect(() => {
		if (!drawerOpen) return;
		onHold(true);
		return () => onHold(false);
	}, [drawerOpen, onHold]);

	useLayoutEffect(() => {
		const place = () => {
			const el = ref.current;
			const rects = rectsFor({ start: words.start, end: words.end + 1 });
			if (!el || rects.length === 0) return;
			const { top, left } = computeToolbarPosition({
				startRect: rects[0],
				endRect: rects[rects.length - 1],
				toolbar: { width: el.offsetWidth, height: el.offsetHeight },
				viewport: { width: window.innerWidth, height: window.innerHeight },
				safeTop: 0,
				safeBottom: 0,
			});
			el.style.top = `${top}px`;
			el.style.left = `${left}px`;
		};
		place();
		window.addEventListener("scroll", place, { capture: true, passive: true });
		return () => window.removeEventListener("scroll", place, { capture: true });
	}, [words, rectsFor]);

	const create = (color: HighlightColor) => {
		const id = randomHexId();
		const now = Date.now();
		setCreatedId(id);
		add.mutate({
			id,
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
		});
		return id;
	};
	const recolor = (color: HighlightColor) => {
		if (!savedId) return void create(color);
		update.mutate({ id: savedId, bookId: book.id, data: { color, updatedAt: Date.now() } });
	};
	const saveNote = () => {
		const id = savedId ?? create("yellow");
		update.mutate({ id, bookId: book.id, data: { note: note || null, updatedAt: Date.now() } });
		setNote(null);
	};

	return (
		<>
			{/* Pressing a button would otherwise move the focus and drop the DOM selection. */}
			<div
				className={drawerOpen ? "invisible" : undefined}
				onPointerDown={(e) => e.preventDefault()}
				onMouseDown={(e) => e.preventDefault()}
			>
				<SelectionToolbar
					ref={ref}
					step={savedId ? "styled" : "actions"}
					selectedColor={(existing?.color as HighlightColor | undefined) ?? null}
					isSingleWord={words.start === words.end}
					onHighlight={() => void (savedId ?? create("yellow"))}
					onColorChange={recolor}
					onNote={() => setNote(existing?.note ?? "")}
					onLookup={() => setLookup(textOf(model, words).replace(/[^\p{L}\p{N}'’-]/gu, ""))}
					onAddToGlossary={() => addToGlossary(textOf(model, words))}
					onDelete={() => {
						if (savedId) remove.mutate({ id: savedId, bookId: book.id });
						onDone();
					}}
				/>
			</div>
			<DictionaryModal
				word={lookup}
				lang={book.language}
				onClose={() => setLookup(null)}
				onAddToGlossary={addToGlossary}
			/>
			<Drawer open={note !== null} onOpenChange={(open) => !open && saveNote()}>
				<DrawerContent>
					<DrawerHeader className="flex flex-row items-center justify-between gap-2">
						<DrawerTitle className="flex-1">Note</DrawerTitle>
						<Button variant="ghost" size="sm" onClick={saveNote}>
							Done
						</Button>
					</DrawerHeader>
					<div className="px-5 pb-6">
						<textarea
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
