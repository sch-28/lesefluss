import { type ReactNode, useEffect, useState } from "react";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import type { Book } from "@/services/db/schema";
import { usePageKeys } from "../pages/use-page-keys";
import type { PositionController } from "../position/types";
import { ChromeFrame } from "./chrome-frame";
import { useReaderFullscreen } from "./fullscreen-frame";
import type { PagesView } from "./layout-views/pages";
import type { BookOutline } from "./outline";
import { PageContents } from "./page-contents";
import { useLabsReaderBack } from "./reader-back";
import { ReaderHeader } from "./reader-header";
import { ReaderNav } from "./reader-nav";
import { useBrowseChrome } from "./use-browse-chrome";
import { useSheets } from "./use-sheets";
import { useVolumeKeys } from "./use-volume-keys";

const NO_EXTRAS = { label: null, markers: () => null, timeLeftWpm: null, ticks: null };
const NO_PLAYBACK = { rsvp: null, voice: { status: "off" as const } };

type Props = {
	book: Book;
	controller: PositionController;
	outline: BookOutline;
	/** Null until the pages opened. */
	view: PagesView | null;
	/** The position the view shows. */
	position: number;
	pageCount: number;
	children: ReactNode;
};

/**
 * The reader's chrome around a page view: the same header, Aa, menu, progress bar
 * and back as for text, without what needs words (search, RSVP, listen, bookmarks).
 */
export function PageChrome({
	book,
	controller,
	outline,
	view,
	position,
	pageCount,
	children,
}: Props) {
	const appearance = useAppearanceSettings();
	const sheets = useSheets(outline.chapters.length > 0);
	const fullscreen = useReaderFullscreen(NO_PLAYBACK);
	const browsing = useBrowsing(controller);
	const column = readerColumnWidthPx(appearance.fontSize, appearance.margin);
	const browse = useBrowseChrome(controller, outline, browsing, true);
	useVolumeKeys(appearance.volumeKeys, view, NO_PLAYBACK);
	usePageKeys(!!view, (move) => {
		if (!view) return;
		if ("by" in move) view.step(move.by);
		else view.turnTo(move.to === "first" ? 0 : pageCount - 1);
	});
	useLabsReaderBack(
		{
			isSelecting: false,
			hasSearchHits: false,
			isRsvp: false,
			isVoiceOn: false,
			isBrowsing: browsing,
		},
		{
			selection: () => {},
			search: () => {},
			rsvp: () => {},
			voice: () => {},
			browse: browse.ask,
		},
	);
	const hasContents = outline.chapters.length > 0;
	return (
		<>
			<ChromeFrame
				fullscreen={fullscreen}
				canRest
				columnPx={column}
				header={
					<ReaderHeader
						book={book}
						columnPx={column}
						isReady={!!view}
						words={null}
						onContents={hasContents ? () => sheets.open("annotations") : null}
						appearance={sheets.appearance}
						fullscreen={fullscreen}
						seriesNav={null}
						onBack={browse.ask}
					/>
				}
				strip={browse.chrome}
				bars={
					view && (
						<ReaderNav
							book={book}
							outline={outline}
							viewWord={position}
							browseAnchor={browsing ? (controller.browseAnchor()?.word ?? null) : null}
							bookmarks={[]}
							api={view.api}
							rsvp={null}
							extras={NO_EXTRAS}
							view={view}
							canRest
						/>
					)
				}
			>
				{children}
			</ChromeFrame>
			{hasContents && view && (
				<PageContents
					bookId={book.id}
					chapters={outline.chapters}
					isOpen={sheets.sheets.annotations}
					onClose={() => sheets.setSheets({ search: false, annotations: false, onContents: false })}
					position={position}
					onJump={view.api.goToWord}
				/>
			)}
		</>
	);
}

function useBrowsing(controller: PositionController) {
	const [browsing, setBrowsing] = useState(() => controller.browseAnchor() !== null);
	useEffect(() => {
		setBrowsing(controller.browseAnchor() !== null);
		return controller.onBrowse((event) => setBrowsing(event.kind === "enter"));
	}, [controller]);
	return browsing;
}
