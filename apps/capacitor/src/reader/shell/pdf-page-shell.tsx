import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { usePageFit } from "@/services/page-fit";
import { pageAnchorOf, setPageAnchor } from "@/services/reader-view";
import type { PageRenderer } from "../pages/page-renderer";
import { PageView } from "../pages/page-view";
import { createPageZoom } from "../pages/page-zoom-store";
import { linkedPages, outlineOfLinkedPdf, type ShownPage } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { PageChrome } from "./page-chrome";
import { PageLinkingStatus } from "./page-linking-status";
import { PagesStatus, useReadAsText } from "./pages-status";
import { linkedPageSpan, linkedPdfRowsOf } from "./pdf-page-bookmarks";
import { UnlinkedNote } from "./unlinked-note";
import { useBookPages } from "./use-book-pages";
import { useHeldSession } from "./use-held-session";
import { usePageLinking } from "./use-page-linking";
import { usePageLook } from "./use-page-look";
import { usePageSitting } from "./use-page-sitting";

type PdfBook = Book & { filePath: string };

const firstPage = () => 0;
const NO_CHAPTERS: Chapter[] = [];

/** A PDF's original pages in the new reader, on the same saved position as its text. */
export function PdfPageShell({ book }: { book: PdfBook }) {
	const opened = useBookPages(book.filePath);
	return (
		<>
			<ReaderAnnouncer />
			{opened.status === "failed" ? (
				<PagesStatus book={book} reason={opened.reason} />
			) : opened.status === "open" ? (
				<OpenPdf book={book} renderer={opened.renderer} />
			) : (
				<PagesStatus book={book} reason={null} />
			)}
		</>
	);
}

function OpenPdf({ book, renderer }: { book: PdfBook; renderer: PageRenderer }) {
	const { isEinkMode } = useTheme();
	const { linking, map } = usePageLinking(book);
	const readAsText = useReadAsText(book);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pdf-pages`, book, () => ({
		pdfWords: book.wordCount,
	}));
	const { pageCount } = renderer;
	const zoom = useMemo(createPageZoom, []);
	const fit = usePageFit(book.id);
	const look = usePageLook(book);
	// While linking, the pages show unlinked, so nothing saves until the map places them.
	const isLinking = linking !== null;
	const positions = useMemo(
		() => (map === undefined && !isLinking ? null : linkedPages(pageCount, map ?? null)),
		[pageCount, map, isLinking],
	);
	const { data: chapters = NO_CHAPTERS } = queryHooks.useStoredChapters(book.id, {
		enabled: !!map,
	});
	const outline = useMemo(
		() =>
			outlineOfLinkedPdf(
				book.wordCount,
				map ?? null,
				chapters,
				linkedPdfRowsOf(map ?? null, book.wordCount, chapters),
			),
		[book.wordCount, map, chapters],
	);
	const controller = session?.controller;
	// Only linked pages say which page a word is on; without them a sitting would count page 1.
	usePageSitting(
		book.id,
		map && positions ? controller : undefined,
		positions?.pageOf ?? firstPage,
	);
	const [shown, setShown] = useState<ShownPage | null>(null);
	const [view, setView] = useState<PagesView | null>(null);
	useEffect(() => {
		if (!controller || !positions) return;
		const attached = attachPagesView(controller, positions, {
			onShow: setShown,
			onLocal: (anchor) => setPageAnchor(book.id, anchor),
			resumeAt: pageAnchorOf(book.id),
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, book.id]);
	const start = shown && positions?.startOf(shown.page);
	const here = useMemo(
		() =>
			shown?.kept != null && start != null
				? { nth: shown.kept - start, tokenizerVersion: book.tokenizerVersion }
				: null,
		[shown, start, book.tokenizerVersion],
	);
	if (!controller) return <PagesStatus book={book} reason={null} />;
	return (
		<PageChrome
			book={book}
			controller={controller}
			outline={outline}
			view={view}
			position={shown?.position ?? 0}
			page={shown?.page ?? 0}
			pageOf={positions?.pageOf ?? firstPage}
			pageCount={pageCount}
			bookmarkSpan={linkedPageSpan(map ?? null, book.wordCount, shown?.page ?? 0)}
			zoom={zoom}
		>
			<PageLinkingStatus linking={linking} />
			{view && shown && !shown.isLinked && !isLinking && <UnlinkedNote bookId={book.id} />}
			{view && shown && (
				<PageView
					renderer={renderer}
					index={shown.page}
					onTurn={view.turnTo}
					onMiddleTap={() => view.cue("toggle")}
					onReadAsText={readAsText}
					isEink={isEinkMode}
					look={look}
					here={here}
					zoom={zoom}
					fit={fit}
				/>
			)}
		</PageChrome>
	);
}
