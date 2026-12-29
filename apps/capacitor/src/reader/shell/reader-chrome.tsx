import { type ReactNode, type RefObject, useCallback, useMemo } from "react";
import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import type { ChapterNav } from "@/pages/reader/chapter-buttons";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { useReaderBookmarks } from "@/pages/reader/use-reader-bookmarks";
import type { Book } from "@/services/db/schema";
import { chromeColumn } from "./chrome-column";
import { ChromeFrame } from "./chrome-frame";
import { DockedControls } from "./docked-controls";
import { useReaderFullscreen } from "./fullscreen-frame";
import type { GlossaryInput } from "./glossary-entry-sheet";
import type { BookOutline } from "./outline";
import type { ProgressExtras } from "./progress-label";
import { useReaderBack } from "./reader-back";
import { ReaderHeader } from "./reader-header";
import { ReaderNav } from "./reader-nav";
import type { ReaderSession } from "./reader-session";
import { ReaderSheets } from "./reader-sheets";
import { SearchHitBar } from "./search-hit-bar";
import type { SessionPause } from "./session-pause-command";
import { useBrowseChrome } from "./use-browse-chrome";
import type { LayoutView } from "./use-layout-view";
import type { Playback } from "./use-playback";
import { useReaderCommands } from "./use-reader-commands";
import { useSearchHits } from "./use-search-hits";
import { useSheets } from "./use-sheets";
import { useTrackedView } from "./use-tracked-view";

type Props = {
	book: Book;
	/** Null until the session opened. */
	outline: BookOutline | null;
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
	hostRef: RefObject<HTMLElement | null>;
	/** Below the progress bar. */
	footer: ReactNode;
	chapterNav: ChapterNav | null;
	progress: ProgressExtras;
	quickRsvp: { isAttached: boolean; open: () => void };
	glossary: GlossaryInput;
	/** Set to open search for a word, as the dictionary's Search in book does. */
	searchRef: RefObject<(query: string) => void>;
	jumpSearchRef: RefObject<(word: number, query: string) => boolean>;
	pause: SessionPause;
};

const NO_API: ReaderApi = {
	mode: "scroll",
	goToWord() {},
	currentWord: () => 0,
	visibleWords: () => null,
	rectsFor: () => [],
	onUserNavigate: () => () => {},
};

/** The header, search, contents, bookmarks, progress bar and palette actions around the book. */
export function ReaderChrome({
	book,
	outline,
	session,
	view,
	playback,
	browsing,
	selection,
	appearance,
	readerWidth,
	...props
}: Props) {
	const controller = session?.controller;
	const api = view?.api ?? null;
	const { rsvp, voice, exitRsvp } = playback;
	// A jump from RSVP lands in the layout as a preview.
	const goToWord = useCallback(
		(word: number) => {
			if (rsvp) exitRsvp();
			api?.goToWord(word);
		},
		[api, rsvp, exitRsvp],
	);
	const tracked = useTrackedView(api, controller, !!rsvp, goToWord);
	const chapters = useMemo(() => outline?.chapters ?? [], [outline]);
	const search = useSearchHits(goToWord, view?.decorations, outline?.searchable, controller);
	const bookmarks = useReaderBookmarks(book.id, tracked.api ?? NO_API, !!tracked.api);
	const rows = useMemo(
		() => outline?.rowsOf(bookmarks.bookmarks) ?? [],
		[bookmarks.bookmarks, outline],
	);
	const sheets = useSheets(chapters.length > 0, selection.clear);
	props.searchRef.current = sheets.searchFor;
	props.jumpSearchRef.current = search.startAtWord;
	const fullscreen = useReaderFullscreen(playback, view);
	const isReady = !!api && !!outline;
	const { column, isMultiColumn, isWide } = chromeColumn(appearance, readerWidth, !!rsvp);
	// Where the bar can rest it lies over the text; RSVP and several columns keep it open in the flow,
	// and so do search hits, since a hit on a page's last line must not hide under their toolbar.
	const canRest = !rsvp && !isMultiColumn && !search.hits;
	const isBrowseShown = !rsvp && voice.status === "off";
	const browse = useBrowseChrome(controller, outline, browsing, isBrowseShown, !!view?.pagesIn);
	useReaderCommands({
		book,
		isReady,
		appearance,
		playback,
		backToVoice: browsing && voice.status !== "off" ? () => controller?.back() : null,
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
		pause: props.pause,
	});
	useReaderBack(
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
			browse: browse.ask,
		},
	);
	return (
		<>
			<ChromeFrame
				fullscreen={fullscreen}
				canRest={canRest}
				columnPx={column}
				header={
					<ReaderHeader
						book={book}
						title={browse.title}
						columnPx={column}
						isWide={isWide}
						isReady={isReady}
						words={{
							playback,
							bookmark: bookmarks,
							quickRsvp: props.quickRsvp,
							onSearch: () => sheets.open("search"),
						}}
						onContents={() => sheets.open("annotations")}
						appearance={sheets.appearance}
						fullscreen={fullscreen}
						chapterNav={props.chapterNav}
						onBack={browse.ask}
					/>
				}
				strip={browse.chrome}
				bars={
					<>
						{!rsvp && (
							<DockedControls
								playback={playback}
								language={book.language ?? null}
								hasChapters={chapters.length > 0}
								controller={controller}
								browsing={browsing}
								api={tracked.api}
							/>
						)}
						<SearchHitBar nav={search} />
						{outline && (
							<ReaderNav
								book={book}
								outline={outline}
								viewWord={tracked.word}
								browseAnchor={browsing ? (controller?.browseAnchor()?.word ?? null) : null}
								bookmarks={rows}
								api={api}
								rsvp={rsvp}
								extras={props.progress}
								view={view}
								canRest={canRest}
								isHeldOpen={!!browse.barRow}
								overlay={browse.barRow}
								showsStatus={canRest}
								isWide={isWide}
							/>
						)}
					</>
				}
			>
				{props.children}
			</ChromeFrame>
			{props.footer}
			{isReady && outline && (
				<ReaderSheets
					book={book}
					text={outline.searchable?.text ?? ""}
					viewChar={outline.searchable?.wordChars[tracked.word ?? 0] ?? 0}
					sheets={sheets.sheets}
					setSheets={sheets.setSheets}
					chapters={chapters}
					bookmarks={rows}
					viewWord={tracked.word ?? 0}
					wordCount={outline.wordCount}
					goToWord={goToWord}
					searchHits={search}
					glossary={props.glossary}
					hostRef={props.hostRef}
				/>
			)}
		</>
	);
}
