import { useTheme } from "@/contexts/theme-context";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Book, Chapter } from "@/services/db/schema";
import { sourceFormatOf } from "@/services/page-books";
import type { PageBookmarks } from "./use-page-bookmarks";

const noop = () => {};

/** The contents of a book shown as pages, with a page book's bookmarks; a jump browses there. `pageOf` is 0-based. */
export function PageContents({
	book,
	chapters,
	bookmarks,
	isOpen,
	onClose,
	position,
	pageOf,
	onJump,
}: {
	book: Book;
	chapters: Chapter[];
	bookmarks: PageBookmarks | null;
	isOpen: boolean;
	onClose: () => void;
	position: number;
	pageOf: (word: number) => number;
	onJump: (word: number) => void;
}) {
	const { theme } = useTheme();
	return (
		<AnnotationsSheet
			isOpen={isOpen}
			opensOnContents
			onClose={onClose}
			theme={theme}
			chapters={chapters}
			currentChapterIndex={chapterIndexAt(chapters, position)}
			chapterPageNumberOf={(start) => pageOf(start) + 1}
			onJumpChapter={(at) => {
				onJump(at);
				onClose();
			}}
			bookmarks={bookmarks?.rows ?? []}
			currentBookmarkId={bookmarks?.currentId ?? null}
			onJumpBookmark={onJump}
			onRenameBookmark={bookmarks?.rename ?? noop}
			onDeleteBookmark={bookmarks?.remove ?? noop}
			highlights={[]}
			onJumpHighlight={noop}
			glossary={[]}
			currentBookId={book.id}
			onOpenEntry={noop}
			onAddEntry={noop}
			hasWords={false}
			keepsContentsTab={sourceFormatOf(book) === "pdf"}
		/>
	);
}
