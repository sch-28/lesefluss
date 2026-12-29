import type { ReactNode } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import type { Book } from "@/services/db/schema";
import { pageLabel } from "@/services/page-books";
import type { Spread } from "../pages/layout/spread-plan";
import { PageDrawingContext } from "../pages/marks/page-drawing";
import { PageMenuHost } from "../pages/page-menu";
import type { PageRenderer } from "../pages/page-renderer";
import { PageSearchHitsContext } from "../pages/page-search-hits";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { PositionController } from "../position/types";
import { useAskedPage } from "./asked-page";
import { ChromeFrame } from "./chrome-frame";
import { useReaderFullscreen } from "./fullscreen-frame";
import type { PageNav } from "./layout-views/pages";
import type { BookOutline } from "./outline";
import { PageBars } from "./page-bars";
import { pageBookmarkCommand } from "./page-bookmark-command";
import { usePageColumns } from "./page-columns";
import { PageContents } from "./page-contents";
import { DrawRail } from "./page-drawing-controls";
import { useHasPageSheet } from "./page-highlights-tab";
import { PageHints } from "./page-hints";
import { pageKeyCommands } from "./page-key-commands";
import { usePageReaderBack } from "./page-reader-back";
import { NO_TEXT, type PageSearchSource, usePageSearch } from "./page-search";
import { type PageSpan, pageSpan } from "./page-span";
import { PausableView, type ShownPause } from "./pausable-view";
import { type HeaderProps, ReaderHeader } from "./reader-header";
import { usePageStatusLine } from "./status-line/status-slot";
import { useBrowseChrome } from "./use-browse-chrome";
import { useBrowsing } from "./use-browsing";
import { usePageBookmarks } from "./use-page-bookmarks";
import { usePageDrawing } from "./use-page-drawing";
import { usePageTurns } from "./use-page-turns";
import { CLOSED, useSheets } from "./use-sheets";

const NO_PLAYBACK = { rsvp: null, voice: { status: "off" as const } };

type Props = {
	book: Book;
	controller: PositionController;
	outline: BookOutline;
	/** Null until the pages opened. */
	view: PageNav | null;
	/** The position the view shows. */
	position: number;
	page: number;
	pageOf: (word: number) => number;
	pageCount: number;
	/** The pages as shown, for the thumbnails; null until they are open. */
	pages?: PageRenderer | null;
	/** Where a page's bookmark is found; a page book's page by default. */
	bookmarkSpanOf?: (page: number) => PageSpan | null;
	zoom: PageZoomStore;
	direction?: Direction;
	/** The spread shown, when double page shows two. */
	spread?: Spread | null;
	/** The spread's width at fit: the header and bar widen to it. */
	spreadWidthPx?: number | null;
	pageComment?: HeaderProps["pageComment"];
	/** A PDF's text search; a comic has none. */
	search?: PageSearchSource | null;
	isScroll?: boolean;
	pause: ShownPause;
	children: ReactNode;
};

/**
 * The reader's chrome around a page view: the same header, Aa, menu, progress bar and back as
 * for text, without RSVP and listen; a PDF's text search. A page book bookmarks pages; a PDF
 * shown as pages bookmarks the first word of the page.
 */
export function PageChrome({
	book,
	controller,
	outline,
	view,
	position,
	page,
	pageOf,
	pageCount,
	pages = null,
	bookmarkSpanOf = pageSpan,
	zoom,
	direction = "ltr",
	spread = null,
	spreadWidthPx = null,
	pageComment = null,
	search: searchSource = null,
	isScroll = false,
	pause,
	children,
}: Props) {
	const appearance = useAppearanceSettings();
	const sheets = useSheets(outline.chapters.length > 0);
	const fullscreen = useReaderFullscreen(NO_PLAYBACK, view);
	const browsing = useBrowsing(controller);
	const { column, isWindowWide, headerColumn } = usePageColumns(appearance, spreadWidthPx);
	const placeOf = (word: number) => pageLabel(pageOf(word), pageCount);
	const shown = pageLabel(page, pageCount);
	const browse = useBrowseChrome(controller, outline, browsing, true, !isScroll, placeOf, shown);
	const pagesShown = { shown: spread ?? [page], count: pageCount, isScroll };
	const drawing = usePageDrawing(book, fullscreen, pageComment, pagesShown);
	useAskedPage(book.id, view, drawing, pages);
	const turns = usePageTurns(view, drawing, appearance.volumeKeys, pagesShown, direction, zoom);
	const search = usePageSearch(searchSource, { book, view, page, pageOf, sheets }, controller);
	usePageReaderBack(browsing, browse.ask, search.nav);
	const bookmarks = usePageBookmarks(book.id, bookmarkSpanOf, page, outline.rowsOf);
	const drawnPages = drawing.marks.drawnPages(pageCount);
	const hasSheet = useHasPageSheet(book, outline, bookmarks.rows, drawnPages);
	const isFree = () => !!view && !sheets.isAnyOpen;
	useRegisterCommands([
		pageBookmarkCommand(bookmarks, isFree),
		...search.commands,
		...pageKeyCommands({ isOpen: !!view, isDrawing: drawing.isOn, isScroll, direction }),
	]);
	const anchor = browsing ? controller.browseAnchor()?.word : undefined;
	const hasText = !!searchSource && searchSource.status !== NO_TEXT;
	const status = usePageStatusLine({ page, pageCount, position, outline, pageOf, column });
	return (
		<PageDrawingContext.Provider value={drawing}>
			<PageSearchHitsContext.Provider value={search.hits}>
				<ChromeFrame
					fullscreen={fullscreen}
					canRest={!search.hits}
					columnPx={column}
					stripColumnPx={headerColumn}
					header={
						<ReaderHeader
							book={book}
							title={browse.title}
							columnPx={headerColumn}
							isReady={!!view}
							words={null}
							onSearch={search.onSearch}
							onContents={hasSheet ? () => sheets.open("annotations") : null}
							pageBookmark={bookmarks}
							pageComment={pageComment}
							drawing={drawing}
							appearance={sheets.appearance}
							fullscreen={fullscreen}
							seriesNav={null}
							onBack={browse.ask}
						/>
					}
					strip={browse.chrome}
					bars={
						<PageBars
							drawing={drawing}
							turns={turns}
							hasText={hasText}
							isWindowWide={isWindowWide}
							hitBar={search.bar}
							view={view}
							page={page}
							pageCount={pageCount}
							anchorPage={anchor === undefined ? null : pageOf(anchor)}
							zoom={zoom}
							isRtl={direction === "rtl"}
							spread={spread}
							browseRow={browse.barRow}
							pages={pages}
						/>
					}
				>
					<PageHints book={book} drawing={drawing} pages={pages} shown={pagesShown.shown} />
					<PausableView pause={pause} isFree={!!view && !sheets.isAnyOpen && !drawing.isOn}>
						<PageMenuHost bookmarkOf={bookmarks.ofPage}>{children}</PageMenuHost>
					</PausableView>
					{drawing.isOn && isWindowWide && (
						<DrawRail
							drawing={drawing}
							hasText={hasText}
							turns={turns}
							isRtl={direction === "rtl"}
							pages={pagesShown}
						/>
					)}
					{status}
				</ChromeFrame>
				{search.sheet}
				{/* An open sheet stays when the last thing it listed is deleted, for Undo to bring it back into. */}
				{(hasSheet || sheets.sheets.annotations) && view && (
					<PageContents
						book={book}
						chapters={outline.chapters}
						bookmarks={bookmarks}
						isOpen={sheets.sheets.annotations}
						onClose={() => sheets.setSheets(CLOSED)}
						position={position}
						pageOf={pageOf}
						view={view}
						pages={pages}
					/>
				)}
			</PageSearchHitsContext.Provider>
		</PageDrawingContext.Provider>
	);
}
