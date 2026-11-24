import { type CSSProperties, type ReactNode, type RefObject, useCallback, useMemo } from "react";
import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { RSVP_COLUMN_PX, readerColumnWidthPx } from "@/pages/reader/column-width";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { useReaderBookmarks } from "@/pages/reader/use-reader-bookmarks";
import { isSpreadAt, pageGeometry } from "@/reader/layouts/page-geometry";
import type { Book } from "@/services/db/schema";
import { bookmarkRows, chaptersOf } from "./book-outline";
import { FullscreenFrame, useReaderFullscreen } from "./fullscreen-frame";
import type { GlossaryInput } from "./glossary-entry-sheet";
import { PlaybackControls } from "./playback-controls";
import type { ProgressExtras } from "./progress-label";
import { useLabsReaderBack } from "./reader-back";
import { ReaderHeader } from "./reader-header";
import { ReaderNav } from "./reader-nav";
import type { ReaderSession } from "./reader-session";
import { ReaderSheets } from "./reader-sheets";
import { SearchHitBar } from "./search-hit-bar";
import type { LayoutView } from "./use-layout-view";
import type { Playback } from "./use-playback";
import { useReaderCommands } from "./use-reader-commands";
import { useSearchHits } from "./use-search-hits";
import { useSheets } from "./use-sheets";
import { useTrackedView } from "./use-tracked-view";

type Props = {
	book: Book;
	text: string;
	session: ReaderSession | null;
	view: LayoutView | null;
	playback: Playback;
	browsing: boolean;
	selection: { isOn: boolean; clear: () => void };
	appearance: ReturnType<typeof useAppearanceSettings>;
	/** The width the book is laid out in; 0 until measured. */
	readerWidth: number;
	/** The book and its modes, between the header and the progress bar. */
	children: ReactNode;
	/** Below the progress bar. */
	footer: ReactNode;
	seriesNav: ReactNode;
	progress: ProgressExtras;
	quickRsvp: { isAttached: boolean; open: () => void };
	glossary: GlossaryInput;
	/** Set to open search for a word, as the dictionary's Search in book does. */
	searchRef: RefObject<(query: string) => void>;
};

const NO_API: ReaderApi = {
	mode: "scroll",
	goToWord() {},
	currentWord: () => 0,
	visibleWords: () => null,
	rectsFor: () => [],
	onUserNavigate: () => () => {},
};

/**
 * The header's and progress bar's width: the text plus the reader margin each side, as
 * in scroll, so a spread's wider page margins do not push them past the text.
 */
function columnWidth(appearance: Props["appearance"], readerWidth: number, isRsvp: boolean) {
	const { fontSize, margin, paginationStyle } = appearance;
	if (isRsvp) return RSVP_COLUMN_PX;
	if (paginationStyle === "page" && readerWidth > 0)
		return pageGeometry(Math.round(readerWidth), margin).pageWidth + 2 * margin;
	return readerColumnWidthPx(fontSize, margin);
}

/** The classic reader's header, search, contents, bookmarks, progress bar and palette actions on the new reader. */
export function ReaderChrome({
	book,
	session,
	view,
	playback,
	browsing,
	selection,
	appearance,
	readerWidth,
	...props
}: Props) {
	const model = session?.renderer.model;
	const controller = session?.controller;
	const api = view?.api ?? null;
	const { rsvp, voice, exitRsvp } = playback;
	// A jump from RSVP lands in the layout as a preview, as the classic reader's does.
	const goToWord = useCallback(
		(word: number) => {
			if (rsvp) exitRsvp();
			api?.goToWord(word);
		},
		[api, rsvp, exitRsvp],
	);
	const tracked = useTrackedView(api, controller, !!rsvp, goToWord);
	const chapters = useMemo(() => (model ? chaptersOf(model) : []), [model]);
	const search = useSearchHits(goToWord, view?.decorations ?? null, model);
	const bookmarks = useReaderBookmarks(book.id, tracked.api ?? NO_API, !!tracked.api);
	const rows = useMemo(
		() => (model ? bookmarkRows(bookmarks.bookmarks, chapters, model) : []),
		[bookmarks.bookmarks, chapters, model],
	);
	const sheets = useSheets(chapters.length > 0);
	props.searchRef.current = sheets.searchFor;
	const fullscreen = useReaderFullscreen(playback);
	const isReady = !!api && !!model;
	const column = columnWidth(appearance, readerWidth, !!rsvp);
	const isSpread = appearance.paginationStyle === "page" && isSpreadAt(Math.round(readerWidth));
	// Where the bar can rest it lies over the text; RSVP and a spread keep it open in the flow, and
	// so do search hits, since a hit on a page's last line must not hide under their toolbar.
	const canRest = !rsvp && !isSpread && !search.hits;
	useReaderCommands({
		book,
		isReady,
		appearance,
		playback,
		chapters,
		goToWord,
		bookmarks,
		bookmarkRows: rows,
		open: sheets.open,
		fullscreen,
		isSelecting: selection.isOn,
		clearSelection: selection.clear,
		isBlocked: selection.isOn || sheets.isAnyOpen,
		view,
		closeSearch: search.hits ? search.close : null,
	});
	useLabsReaderBack(
		{
			isSelecting: selection.isOn,
			hasSearchHits: !!search.hits,
			isRsvp: !!rsvp,
			isVoiceOn: voice.status !== "off",
			isBrowsing: browsing,
		},
		{
			selection: selection.clear,
			search: search.close,
			rsvp: playback.exitRsvp,
			voice: voice.stop,
			browse: () => controller?.back(),
		},
	);

	return (
		<>
			<FullscreenFrame fullscreen={fullscreen}>
				<ReaderHeader
					book={book}
					columnPx={column}
					isReady={isReady}
					playback={playback}
					quickRsvp={props.quickRsvp}
					onSearch={() => sheets.open("search")}
					onContents={() => sheets.open("annotations")}
					appearance={sheets.appearance}
					bookmark={bookmarks}
					fullscreen={fullscreen}
					seriesNav={props.seriesNav}
				/>
			</FullscreenFrame>
			<div
				className={canRest ? "reader-nav-room relative flex min-h-0 flex-1 flex-col" : "contents"}
			>
				{props.children}
				<div
					className={canRest ? "absolute inset-x-0 bottom-0" : "relative"}
					style={{ "--reader-column": `${column}px` } as CSSProperties}
				>
					<PlaybackControls playback={playback} />
					<SearchHitBar nav={search} />
					{model && (
						<ReaderNav
							book={book}
							model={model}
							chapters={chapters}
							viewWord={tracked.word}
							browseAnchor={browsing ? (controller?.browseAnchor()?.word ?? null) : null}
							bookmarks={rows}
							api={api}
							rsvp={rsvp}
							extras={props.progress}
							browsing={browsing && !rsvp}
							controller={controller}
							view={view}
							canRest={canRest}
						/>
					)}
				</div>
			</div>
			{props.footer}
			{isReady && (
				<ReaderSheets
					book={book}
					text={props.text}
					sheets={sheets.sheets}
					setSheets={sheets.setSheets}
					chapters={chapters}
					bookmarks={rows}
					viewWord={tracked.word ?? 0}
					goToWord={goToWord}
					onSearchJump={search.start}
					glossary={props.glossary}
				/>
			)}
		</>
	);
}
