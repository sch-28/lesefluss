import { IconButton } from "@lesefluss/ui/icon-button";
import { ListTree } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useTheme } from "@/contexts/theme-context";
import AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Book } from "@/services/db/schema";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import type { PositionController } from "../position/controller";
import { outlineOfPages } from "./outline";
import { ScrubBar } from "./scrub-bar";
import { useHeldSession } from "./use-held-session";

const NO_EXTRAS = { label: null, markers: () => null, timeLeftWpm: null, ticks: null };
const noop = () => {};

/** Jumps browse there, as a text jump does, and the view shows it; no page layout writes a position. */
function pageApi(controller: PositionController, onShown: (word: number) => void): ReaderApi {
	let shown = controller.word();
	return {
		mode: "page",
		goToWord(word) {
			controller.jump(word);
			shown = word;
			onShown(word);
		},
		currentWord: () => shown,
		visibleWords: () => null,
		rectsFor: () => [],
		onUserNavigate: () => noop,
	};
}

/** The pages kind: header, contents and progress over the page view, with no text loaded. */
export function PageBookShell({ book }: { book: Book }) {
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [word, setWord] = useState<number | null>(null);
	const [isContentsOpen, setContentsOpen] = useState(false);
	const { theme } = useTheme();
	const outline = useMemo(() => session && outlineOfPages(session.pages), [session]);
	const api = useMemo(() => session && pageApi(session.controller, setWord), [session]);
	const shown = word ?? session?.controller.word() ?? book.wordPosition;
	const contents = (
		<IconButton
			aria-label="Contents"
			title="Contents"
			disabled={!outline}
			onClick={() => setContentsOpen(true)}
		>
			<ListTree />
		</IconButton>
	);
	return (
		<>
			<PageHeader width="text" title={book.title} backTo="/tabs/library" right={contents} />
			<ReaderAnnouncer />
			{session && outline && api && (
				<>
					<PagePlaceholder position={shown} pageCount={session.pages.pageCount} />
					<ScrubBar
						book={book}
						outline={outline}
						viewWord={shown}
						browseAnchor={session.controller.browseAnchor()?.word ?? null}
						bookmarks={[]}
						api={api}
						rsvp={null}
						extras={NO_EXTRAS}
						isResting={false}
						onShow={noop}
					/>
					<AnnotationsSheet
						isOpen={isContentsOpen}
						opensOnContents
						onClose={() => setContentsOpen(false)}
						theme={theme}
						chapters={outline.chapters}
						currentChapterIndex={chapterIndexAt(outline.chapters, shown)}
						onJumpChapter={(at) => {
							api.goToWord(at);
							setContentsOpen(false);
						}}
						bookmarks={[]}
						currentBookmarkId={null}
						onJumpBookmark={api.goToWord}
						onRenameBookmark={noop}
						onDeleteBookmark={noop}
						highlights={[]}
						onJumpHighlight={noop}
						glossary={[]}
						currentBookId={book.id}
						onOpenEntry={noop}
						onAddEntry={noop}
					/>
				</>
			)}
		</>
	);
}
