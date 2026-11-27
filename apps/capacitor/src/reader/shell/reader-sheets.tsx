import { useTheme } from "@/contexts/theme-context";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import SearchModal from "@/pages/reader/search-modal";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { focusBack } from "./focus-back";
import { GlossaryEntrySheet, type GlossaryInput } from "./glossary-entry-sheet";
import { CLOSED, type SheetState } from "./use-sheets";

type Props = {
	book: Book;
	text: string;
	sheets: SheetState;
	setSheets: (next: SheetState) => void;
	chapters: Chapter[];
	bookmarks: BookmarkRow[];
	viewWord: number;
	wordCount: number;
	/** A jump preview: the saved position stays until the user reads there. */
	goToWord: (word: number) => void;
	onSearchJump: (charOffset: number, query: string) => void;
	glossary: GlossaryInput;
	hostRef: { readonly current: HTMLElement | null };
};

/** The classic reader's search and its contents and annotations sheet, over the new reader. */
export function ReaderSheets(props: Props) {
	const { book, sheets, setSheets, goToWord } = props;
	const { theme } = useTheme();
	const { data: highlights = [] } = queryHooks.useHighlights(book.id);
	const { data: glossary = [] } = queryHooks.useGlossary(book.id);
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const { mutate: remove } = queryHooks.useDeleteBookmark();
	const close = () => setSheets(CLOSED);
	const refocus = (event: Event) => focusBack(event, props.hostRef.current, null);
	const bookmarkHere = lastAtOrBefore(props.bookmarks, props.viewWord, (r) => r.word);
	return (
		<>
			<SearchModal
				isOpen={sheets.search}
				onClose={close}
				content={props.text}
				onJump={props.onSearchJump}
				theme={theme}
				initialQuery={sheets.query}
				onCloseAutoFocus={refocus}
			/>
			<AnnotationsSheet
				isOpen={sheets.annotations}
				opensOnContents={sheets.onContents}
				onClose={close}
				theme={theme}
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
				onJumpHighlight={(h) => goToWord(h.startWord)}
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
				onCloseAutoFocus={refocus}
			/>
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
