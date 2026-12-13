import type { ReactNode } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useElementWidth } from "@/hooks/use-element-width";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import { WIDE_MIN_PX } from "@/reader/layouts/reader-geometry";
import type { Book } from "@/services/db/schema";
import { pageLabel } from "@/services/page-books";
import type { Spread } from "../pages/layout/spread-plan";
import { PageDrawingContext } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { PositionController } from "../position/types";
import { ChromeFrame } from "./chrome-frame";
import { useReaderFullscreen } from "./fullscreen-frame";
import type { PageNav } from "./layout-views/pages";
import type { BookOutline } from "./outline";
import { PageBar } from "./page-bar";
import { pageBookmarkCommand } from "./page-bookmark-command";
import { PageContents } from "./page-contents";
import { DrawDock, DrawRail } from "./page-drawing-controls";
import { usePageReaderBack } from "./page-reader-back";
import { PageThumbnails } from "./page-thumbnails";
import { PausableView, type ShownPause } from "./pausable-view";
import { type HeaderProps, ReaderHeader } from "./reader-header";
import { usePageStatusLine } from "./status-line/status-slot";
import { useBrowseChrome } from "./use-browse-chrome";
import { useBrowsing } from "./use-browsing";
import { type PageSpan, pageSpan, usePageBookmarks } from "./use-page-bookmarks";
import { usePageDrawing } from "./use-page-drawing";
import { usePageTurnKeys } from "./use-page-turn-keys";
import { useSheets } from "./use-sheets";
import { useVolumeKeys } from "./use-volume-keys";

const NO_PLAYBACK = { rsvp: null, voice: { status: "off" as const } };
const DOCUMENT = { current: document.documentElement };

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
	/** Where the shown page's bookmark is found; a page book's page by default. */
	bookmarkSpan?: PageSpan | null;
	zoom: PageZoomStore;
	direction?: Direction;
	/** The spread shown, when double page shows two. */
	spread?: Spread | null;
	/** The spread's width at fit: the header and bar widen to it. */
	spreadWidthPx?: number | null;
	pageComment?: HeaderProps["pageComment"];
	isScroll?: boolean;
	pause: ShownPause;
	children: ReactNode;
};

/**
 * The reader's chrome around a page view: the same header, Aa, menu, progress bar
 * and back as for text, without what needs words (search, RSVP, listen). A page
 * book bookmarks pages; a PDF shown as pages bookmarks the first word of the page.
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
	bookmarkSpan = pageSpan(page),
	zoom,
	direction = "ltr",
	spread = null,
	spreadWidthPx = null,
	pageComment = null,
	isScroll = false,
	pause,
	children,
}: Props) {
	const appearance = useAppearanceSettings();
	const sheets = useSheets(outline.chapters.length > 0);
	const fullscreen = useReaderFullscreen(NO_PLAYBACK, view);
	const browsing = useBrowsing(controller);
	const textColumn = readerColumnWidthPx(appearance.fontSize, appearance.margin);
	const column = Math.max(textColumn, spreadWidthPx ?? 0);
	// From WIDE_MIN_PX the header spans the window, as the text reader's does (chromeColumn).
	const windowWidth = useElementWidth(DOCUMENT);
	const isWindowWide = windowWidth >= WIDE_MIN_PX;
	const headerColumn = isWindowWide ? windowWidth : column;
	const browse = useBrowseChrome(controller, outline, browsing, true, !isScroll, (word) =>
		pageLabel(pageOf(word), pageCount),
	);
	const drawing = usePageDrawing(book, fullscreen, pageComment);
	// While drawing nothing turns a page: the place it saves stays where drawing began.
	const turnable = drawing.isOn ? null : view;
	useVolumeKeys(appearance.volumeKeys, turnable, NO_PLAYBACK);
	usePageTurnKeys(turnable, pageCount, direction, zoom);
	usePageReaderBack(browsing, browse.ask);
	const bookmarks = usePageBookmarks(book.id, bookmarkSpan, outline.rowsOf);
	const rows = [outline.chapters, outline.blockStarts, bookmarks.rows, drawing.marks.drawnPages()];
	const hasSheet = rows.some((list) => list.length > 0);
	useRegisterCommands([pageBookmarkCommand(bookmarks, () => !!view && !sheets.isAnyOpen)]);
	const anchor = browsing ? controller.browseAnchor()?.word : undefined;
	const status = usePageStatusLine({ page, pageCount, position, outline, pageOf, column });
	return (
		<PageDrawingContext.Provider value={drawing}>
			<ChromeFrame
				fullscreen={fullscreen}
				canRest
				columnPx={column}
				header={
					<ReaderHeader
						book={book}
						title={browse.title}
						columnPx={headerColumn}
						isReady={!!view}
						words={null}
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
					drawing.isOn
						? !isWindowWide && <DrawDock drawing={drawing} />
						: view && (
								<PageBar
									view={view}
									page={page}
									pageCount={pageCount}
									anchorPage={anchor === undefined ? null : pageOf(anchor)}
									zoom={zoom}
									isRtl={direction === "rtl"}
									spread={spread}
									isHeldOpen={!!browse.barRow}
									overlay={browse.barRow}
								>
									{pages && <PageThumbnails renderer={pages} page={page} onJump={view.jumpTo} />}
								</PageBar>
							)
				}
			>
				<PausableView pause={pause} isFree={!!view && !sheets.isAnyOpen && !drawing.isOn}>
					{children}
				</PausableView>
				{drawing.isOn && isWindowWide && <DrawRail drawing={drawing} />}
				{status}
			</ChromeFrame>
			{hasSheet && view && (
				<PageContents
					book={book}
					chapters={outline.chapters}
					bookmarks={bookmarks}
					isOpen={sheets.sheets.annotations}
					onClose={() => sheets.setSheets({ search: false, annotations: false, onContents: false })}
					position={position}
					pageOf={pageOf}
					view={view}
				/>
			)}
		</PageDrawingContext.Provider>
	);
}
