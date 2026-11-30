import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { usePageFit } from "@/services/page-fit";
import { pageAnchorOf, setPageAnchor } from "@/services/reader-view";
import type { PageRenderer } from "../pages/page-renderer";
import { PageView } from "../pages/page-view";
import { createPageZoom } from "../pages/page-zoom-store";
import { keptFile } from "../pages/pages-file";
import { usePageEnd } from "./collection-next";
import { linkedPages, type ShownPage } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { PageChrome } from "./page-chrome";
import { PageLinkingStatus } from "./page-linking-status";
import { PagesStatus, useReadAsText } from "./pages-status";
import { linkedPageSpan } from "./pdf-page-bookmarks";
import { UnlinkedNote } from "./unlinked-note";
import { useBookPages } from "./use-book-pages";
import { useHeldSession } from "./use-held-session";
import { useLinkedPdfOutline } from "./use-linked-pdf-outline";
import { usePageLinking } from "./use-page-linking";
import { usePageLook } from "./use-page-look";
import { usePageSitting } from "./use-page-sitting";
import { useShownPages } from "./use-shown-pages";

type PdfBook = Book & { filePath: string };

const firstPage = () => 0;

/** A PDF's original pages in the new reader, on the same saved position as its text. */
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
	const { isEinkMode } = useTheme();
	const { linking, map } = usePageLinking(book);
	const readAsText = useReadAsText(book);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pdf-pages`, book, () => ({
		pdfWords: book.wordCount,
	}));
	const { pageCount } = file;
	const zoom = useMemo(createPageZoom, []);
	const fit = usePageFit(book.id);
	const look = usePageLook(book);
	// While linking, the pages show unlinked, so nothing saves until the map places them.
	const isLinking = linking !== null;
	const positions = useMemo(
		() => (map === undefined && !isLinking ? null : linkedPages(pageCount, map ?? null)),
		[pageCount, map, isLinking],
	);
	const outline = useLinkedPdfOutline(book, map);
	const controller = session?.controller;
	// Only linked pages say which page a word is on; without them a sitting would count page 1.
	usePageSitting(
		book.id,
		map && positions ? controller : undefined,
		positions?.pageOf ?? firstPage,
	);
	const [shown, setShown] = useState<ShownPage | null>(null);
	const [view, setView] = useState<PagesView | null>(null);
	const { pastEnd, ui: endOffer } = usePageEnd(book, view, controller, map ? positions : null);
	const { renderer, onLink, confirm } = useShownPages(file, book, view?.jumpTo ?? null);
	useEffect(() => {
		if (!controller || !positions) return;
		const attached = attachPagesView(controller, positions, {
			onShow: setShown,
			onLocal: (anchor) => setPageAnchor(book.id, anchor),
			resumeAt: pageAnchorOf(book.id),
			pastEnd,
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, book.id, pastEnd]);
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
			pages={renderer}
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
					onPastEnd={view.isPastEndOffered() ? () => view.step(1) : undefined}
					onMiddleTap={() => view.cue("toggle")}
					onReadAsText={readAsText}
					isEink={isEinkMode}
					look={look}
					here={here}
					zoom={zoom}
					fit={fit}
					onLink={onLink}
				/>
			)}
			{endOffer}
			{confirm}
		</PageChrome>
	);
}
