import type { AnnotationsData } from "@/pages/reader/annotations-panel";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import SearchModal from "@/pages/reader/search-modal";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { sourceFormatOf } from "@/services/page-books";
import { focusBack, focusBook } from "./focus-back";
import { GlossaryEntrySheet, type GlossaryInput } from "./glossary-entry-sheet";
import { ReaderPane } from "./reader-pane";
import { TextDrawings } from "./text-drawings";
import type { PaneControls } from "./use-pane-controls";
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
	pane: PaneControls;
};

/** The search, and the contents and annotations: a sheet over the book, or the pane beside it. */
export function ReaderSheets(props: Props) {
	const { book, sheets, setSheets, goToWord, pane } = props;
	const { data: highlights = [] } = queryHooks.useHighlights(book.id);
	const { data: glossary = [] } = queryHooks.useGlossary(book.id);
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const remove = queryHooks.useDeleteBookmark();
	const close = () => setSheets(CLOSED);
	const refocus = (event: Event) => focusBack(event, props.hostRef.current, null);
	const bookmarkHere = lastAtOrBefore(props.bookmarks, props.viewWord, (r) => r.word);
	const annotations = (drawings?: AnnotationsData["drawings"]) => {
		const data: AnnotationsData = {
			chapters: props.chapters,
			currentChapterIndex: chapterIndexAt(props.chapters, props.viewWord),
			onJumpChapter: goToWord,
			goToPercent: { wordCount: props.wordCount, onGoTo: goToWord },
			seriesId: book.seriesId ?? null,
			bookmarks: props.bookmarks,
			currentBookmarkId: bookmarkHere?.id ?? null,
			onJumpBookmark: goToWord,
			onRenameBookmark: (id, label) => rename({ id, bookId: book.id, label }),
			onDeleteBookmark: (id) => remove({ id, bookId: book.id }),
			highlights,
			onJumpHighlight: (h) => props.searchHits.jumpToWord(h.startWord),
			glossary,
			currentBookId: book.id,
			// The entry's own drawer replaces the sheet; beside the pane it only lies over the book.
			onOpenEntry: (entry) => {
				close();
				props.glossary.editor.open(entry);
			},
			onAddEntry: () => {
				close();
				props.glossary.editor.addDraft();
			},
			drawings,
		};
		return (
			<>
				<AnnotationsSheet
					{...data}
					isOpen={sheets.annotations}
					opensOnContents={sheets.onContents}
					onClose={close}
					onKeepOpen={pane.canDock ? pane.keepOpen : undefined}
					onCloseAutoFocus={refocus}
				/>
				{pane.isOpen && pane.slot && (
					<ReaderPane
						slot={pane.slot}
						pane={pane}
						data={data}
						onDone={() => focusBook(props.hostRef.current)}
					/>
				)}
			</>
		);
	};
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
