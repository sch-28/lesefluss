import { useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { pageAnchorOf, setPageAnchor } from "@/services/reader-view";
import type { PageRenderer } from "../pages/page-renderer";
import { createPageZoom } from "../pages/page-zoom-store";
import { keptFile } from "../pages/pages-file";
import { pageZoomLevelOf, setPageZoomLevel } from "../pages/remembered-zoom";
import { usePageEnd } from "./collection-next";
import { FileView } from "./file-view";
import { attachLayoutView } from "./layout-views/layout-view";
import { linkedPages, type ShownPage } from "./layout-views/page-positions";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { PageChrome } from "./page-chrome";
import { PageLinkingStatus } from "./page-linking-status";
import { PagesStatus, useReadAsText } from "./pages-status";
import { linkedPageSpan } from "./pdf-page-bookmarks";
import { UnlinkedNote } from "./unlinked-note";
import { useBookPages } from "./use-book-pages";
import { useHeldSession } from "./use-held-session";
import { useLinkedPdfOutline } from "./use-linked-pdf-outline";
import { usePageLinking } from "./use-page-linking";
import { pageOptionsOf } from "./use-page-options";
import { usePageSitting } from "./use-page-sitting";
import { usePageSpreads } from "./use-page-spreads";
import { usePdfWords } from "./use-page-text";
import { useSessionPause } from "./use-session-pause";
import { useShownPages } from "./use-shown-pages";

type PdfBook = Book & { filePath: string };

const firstPage = () => 0;

/** A PDF's original pages in the reader, on the same saved position as its text. */
export function PdfPageShell({ book }: { book: PdfBook }) {
	const opened = useBookPages(useMemo(() => keptFile(book.filePath), [book.filePath]));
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

function OpenPdf({ book, renderer: file }: { book: PdfBook; renderer: PageRenderer }) {
	const { linking, map } = usePageLinking(book);
	const readAsText = useReadAsText(book);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pdf-pages`, book, () => ({
		pdfWords: book.wordCount,
	}));
	const { pageCount } = file;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the store lives for the open book
	const zoom = useMemo(
		() => createPageZoom(pageZoomLevelOf(book.id), (level) => setPageZoomLevel(book.id, level)),
		[],
	);
	// While linking, the pages show unlinked, so nothing saves until the map places them.
	const isLinking = linking !== null;
	const positions = useMemo(
		() =>
			map === undefined && !isLinking ? null : linkedPages(pageCount, map ?? null, book.wordCount),
		[pageCount, map, isLinking, book.wordCount],
	);
	const outline = useLinkedPdfOutline(book, map);
	const controller = session?.controller;
	const pause = useSessionPause();
	// Only linked pages say which page a word is on; without them a sitting would count page 1.
	usePageSitting(
		book.id,
		map && positions ? controller : undefined,
		positions?.pageOf ?? firstPage,
		pause.paused,
	);
	const [shown, setShown] = useState<ShownPage | null>(null);
	const [view, setView] = useState<PagesView | StripView | null>(null);
	const layout = usePageSpreads(book, view, shown?.page ?? null);
	const { isScroll, spreads, isLayoutKnown } = layout;
	const end = usePageEnd(book, view, controller, map ? positions : null);
	const { direction } = pageOptionsOf(book);
	const { renderer, rotation, onLink, confirm } = useShownPages(file, book, view?.jumpTo ?? null);
	useEffect(() => {
		if (!controller || !positions || !isLayoutKnown) return;
		// A switch of layout attaches the other view at the kept word: nothing is saved.
		const attached = attachLayoutView(controller, positions, isScroll, {
			onShow: setShown,
			onLocal: (anchor) => setPageAnchor(book.id, anchor),
			resumeAt: pageAnchorOf(book.id),
			pastEnd: end.pastEnd,
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, book.id, end.pastEnd, isScroll, isLayoutKnown]);
	const words = usePdfWords(file, book, { rotation, map, shown, positions });
	if (!controller || !isLayoutKnown) return <PagesStatus book={book} reason={null} />;
	const page = shown?.page ?? 0;
	return (
		<PageChrome
			book={book}
			controller={controller}
			outline={outline}
			view={view}
			position={shown?.position ?? 0}
			page={page}
			pageOf={positions?.pageOf ?? firstPage}
			pageCount={pageCount}
			pages={renderer}
			bookmarkSpan={linkedPageSpan(map ?? null, book.wordCount, page)}
			zoom={zoom}
			direction={isScroll ? "ltr" : direction}
			spread={layout.spread}
			spreadWidthPx={layout.spreadWidthPx}
			isScroll={isScroll}
			pause={pause}
		>
			<PageLinkingStatus linking={linking} />
			{view && shown && !shown.isLinked && !isLinking && <UnlinkedNote bookId={book.id} />}
			{view && shown && (
				<FileView
					book={book}
					renderer={renderer}
					rotation={rotation}
					view={view}
					page={shown.page}
					zoom={zoom}
					direction={direction}
					spreads={spreads}
					onPlan={layout.onPlan}
					onLink={onLink}
					stripEnd={end.stripEnd}
					textPdf={{ onReadAsText: readAsText, ...words }}
				/>
			)}
			{end.ui}
			{confirm}
		</PageChrome>
	);
}
