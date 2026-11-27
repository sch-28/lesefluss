import { useTheme } from "@/contexts/theme-context";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Chapter } from "@/services/db/schema";
import type { PageBookmarks } from "./use-page-bookmarks";

const noop = () => {};

/** The contents of a book shown as pages, with a page book's bookmarks; a jump browses there. */
export function PageContents({
	bookId,
	chapters,
	bookmarks,
	isOpen,
	onClose,
	position,
	pageOf,
	onJump,
}: {
	bookId: string;
	chapters: Chapter[];
	bookmarks: PageBookmarks | null;
	isOpen: boolean;
	onClose: () => void;
	position: number;
	/** The 0-based page a position is on. */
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
			currentBookId={bookId}
			onOpenEntry={noop}
			onAddEntry={noop}
			hasWords={false}
		/>
	);
}
