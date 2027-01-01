import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Book, Chapter } from "@/services/db/schema";
import { sourceFormatOf } from "@/services/page-books";
import type { PageRenderer } from "../pages/page-renderer";
import type { PageNav } from "./layout-views/pages";
import { usePageDrawingsTab } from "./page-drawings-list";
import { usePageHighlightsTab } from "./page-highlights-tab";
import type { PageBookmarks } from "./use-page-bookmarks";

const noop = () => {};

/** The contents of a book shown as pages, with its bookmarks, highlights and the pages drawn on; a jump browses there. `pageOf` is 0-based. */
export function PageContents({
	book,
	chapters,
	bookmarks,
	isOpen,
	onClose,
	position,
	pageOf,
	view,
	pages,
}: {
	book: Book;
	chapters: Chapter[];
	bookmarks: PageBookmarks | null;
	isOpen: boolean;
	onClose: () => void;
	position: number;
	pageOf: (word: number) => number;
	view: PageNav;
	/** The pages as shown. */
	pages: PageRenderer | null;
}) {
	return (
		<AnnotationsSheet
			isOpen={isOpen}
			opensOn="contents"
			onClose={onClose}
			chapters={chapters}
			currentChapterIndex={chapterIndexAt(chapters, position)}
			chapterPageNumberOf={(start) => pageOf(start) + 1}
			onJumpChapter={(at) => {
				view.api.goToWord(at);
				onClose();
			}}
			bookmarks={bookmarks?.rows ?? []}
			currentBookmarkId={bookmarks?.currentId ?? null}
			onJumpBookmark={view.api.goToWord}
			onRenameBookmark={bookmarks?.rename ?? noop}
			onDeleteBookmark={bookmarks?.remove ?? noop}
			glossary={[]}
			currentBookId={book.id}
			onOpenEntry={noop}
			onAddEntry={noop}
			{...usePageHighlightsTab(book, view)}
			keepsContentsTab={sourceFormatOf(book) === "pdf"}
			drawings={usePageDrawingsTab(view.jumpTo, pages)}
		/>
	);
}
