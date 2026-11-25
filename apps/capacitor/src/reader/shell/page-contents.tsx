import { useTheme } from "@/contexts/theme-context";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Chapter } from "@/services/db/schema";

const noop = () => {};

/** A page book's contents: the sheet's chapters only, a jump browses there. */
export function PageContents({
	bookId,
	chapters,
	isOpen,
	onClose,
	position,
	onJump,
}: {
	bookId: string;
	chapters: Chapter[];
	isOpen: boolean;
	onClose: () => void;
	position: number;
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
			onJumpChapter={(at) => {
				onJump(at);
				onClose();
			}}
			bookmarks={[]}
			currentBookmarkId={null}
			onJumpBookmark={onJump}
			onRenameBookmark={noop}
			onDeleteBookmark={noop}
			highlights={[]}
			onJumpHighlight={noop}
			glossary={[]}
			currentBookId={bookId}
			onOpenEntry={noop}
			onAddEntry={noop}
		/>
	);
}
