import type { ComponentProps } from "react";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import SearchModal from "@/pages/reader/search-modal";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { sourceFormatOf } from "@/services/page-books";
import { focusBack } from "./focus-back";
import { GlossaryEntrySheet, type GlossaryInput } from "./glossary-entry-sheet";
import { TextDrawings } from "./text-drawings";
import { CLOSED, type SheetState } from "./use-sheets";

type Props = {
	book: Book;
	text: string;
	/** The char offset of the word on screen. */
	viewChar: number;
	sheets: SheetState;
	setSheets: (next: SheetState) => void;
	chapters: Chapter[];
	bookmarks: BookmarkRow[];
	viewWord: number;
	wordCount: number;
	/** A jump preview: the saved position stays until the user reads there. */
	goToWord: (word: number) => void;
	searchHits: { start(charOffset: number, query: string): void; jumpToWord(word: number): void };
	glossary: GlossaryInput;
	hostRef: { readonly current: HTMLElement | null };
};

/** The search and the contents and annotations sheet, over the book. */
export function ReaderSheets(props: Props) {
	const { book, sheets, setSheets, goToWord } = props;
	const { data: highlights = [] } = queryHooks.useHighlights(book.id);
	const { data: glossary = [] } = queryHooks.useGlossary(book.id);
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const remove = queryHooks.useDeleteBookmark();
	const close = () => setSheets(CLOSED);
	const refocus = (event: Event) => focusBack(event, props.hostRef.current, null);
	const bookmarkHere = lastAtOrBefore(props.bookmarks, props.viewWord, (r) => r.word);
	const annotations = (drawings?: ComponentProps<typeof AnnotationsSheet>["drawings"]) => (
		<AnnotationsSheet
			isOpen={sheets.annotations}
			opensOnContents={sheets.onContents}
			onClose={close}
			chapters={props.chapters}
			currentChapterIndex={chapterIndexAt(props.chapters, props.viewWord)}
			onJumpChapter={goToWord}
			goToPercent={{ wordCount: props.wordCount, onGoTo: goToWord }}
			seriesId={book.seriesId ?? null}
			bookmarks={props.bookmarks}
			currentBookmarkId={bookmarkHere?.id ?? null}
			onJumpBookmark={goToWord}
			onRenameBookmark={(id, label) => rename({ id, bookId: book.id, label })}
			onDeleteBookmark={(id) => remove({ id, bookId: book.id })}
			highlights={highlights}
			onJumpHighlight={(h) => props.searchHits.jumpToWord(h.startWord)}
			glossary={glossary}
			currentBookId={book.id}
			onOpenEntry={(entry) => {
				close();
				props.glossary.editor.open(entry);
			}}
			onAddEntry={() => {
				close();
				props.glossary.editor.addDraft();
			}}
			drawings={drawings}
			onCloseAutoFocus={refocus}
		/>
	);
	return (
		<>
			<SearchModal
				isOpen={sheets.search}
				onClose={close}
				content={props.text}
				fromChar={props.viewChar}
				onJump={props.searchHits.start}
				highlights={highlights}
				wordCount={props.wordCount}
				onJumpWord={props.searchHits.jumpToWord}
				initialQuery={sheets.query}
				onCloseAutoFocus={refocus}
			/>
			{sourceFormatOf(book) === "pdf" ? (
				<TextDrawings book={book}>{annotations}</TextDrawings>
			) : (
				annotations()
			)}
			<GlossaryEntrySheet
				{...props.glossary}
				bookId={book.id}
				viewWord={props.viewWord}
				goToWord={goToWord}
				onCloseAutoFocus={refocus}
			/>
		</>
	);
}
