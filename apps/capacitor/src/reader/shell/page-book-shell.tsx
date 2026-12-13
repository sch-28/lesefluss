import { useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { createPageZoom } from "../pages/page-zoom-store";
import { pageZoomLevelOf, setPageZoomLevel } from "../pages/remembered-zoom";
import { usePageEnd } from "./collection-next";
import { FilePages } from "./file-pages";
import { attachLayoutView } from "./layout-views/layout-view";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { PageChrome } from "./page-chrome";
import { usePageDiscussion } from "./page-discussion";
import { LoadingHeader } from "./reader-opening";
import { useBookFile } from "./use-book-file";
import { useFileHints } from "./use-file-hints";
import { useHeldSession } from "./use-held-session";
import { type JumpRequest, useJumpStart } from "./use-jump-start";
import { useDirectionHint } from "./use-page-options";
import { usePageSitting } from "./use-page-sitting";
import { usePageSpreads } from "./use-page-spreads";
import { useSessionPause } from "./use-session-pause";

type Props = { book: Book; filePath: string | null; jumpRequest?: JumpRequest };

/** A book of pages only: its position counts pages, and its file draws them once it is on the device or in reach in the user's storage. */
export function PageBookShell({ book, filePath, jumpRequest }: Props) {
	const file = useBookFile(book, filePath);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the store lives for the open book
	const zoom = useMemo(
		() => createPageZoom(pageZoomLevelOf(book.id), (level) => setPageZoomLevel(book.id, level)),
		[],
	);
	const [view, setView] = useState<PagesView | StripView | null>(null);
	const layout = usePageSpreads(book, view, shown?.page ?? null);
	const { isScroll, spreads, spread, isLayoutKnown } = layout;
	const { shownPages, hint, onPages, outline } = useFileHints(session?.pages);
	const direction = useDirectionHint(book, hint);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	const positions = useMemo(() => wholePages(pageCount), [pageCount]);
	const pageEnd = usePageEnd(book, view, controller, positions, isScroll ? "strip" : "pages");
	const { pastEnd, ui: endOffer, stripEnd } = pageEnd;
	const shownPagesList = useMemo(
		() => (spread ?? (shown ? [shown.page] : [])) as number[],
		[spread, shown],
	);
	const discussion = usePageDiscussion({ book, session, shownPages: shownPagesList });
	const pause = useSessionPause();
	usePageSitting(book.id, controller, undefined, pause.paused);
	useEffect(() => {
		if (!controller || !isLayoutKnown) return;
		// A switch of layout attaches the other view at the kept place: nothing is saved.
		const attached = attachLayoutView(controller, positions, isScroll, {
			onShow: setShown,
			pastEnd,
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, isScroll, pastEnd, isLayoutKnown]);
	useJumpStart(jumpRequest, view?.api.goToWord ?? null);
	if (!session || !outline || !isLayoutKnown)
		return (
			<>
				<LoadingHeader book={book} />
				<ReaderAnnouncer />
			</>
		);
	const position = shown?.position ?? 0;
	return (
		<>
			<ReaderAnnouncer />
			<PageChrome
				book={book}
				controller={session.controller}
				outline={outline}
				view={view}
				position={position}
				page={shown?.page ?? 0}
				pageOf={positions.pageOf}
				pageCount={pageCount}
				pages={shownPages}
				zoom={zoom}
				direction={isScroll ? "ltr" : direction}
				spread={spread}
				spreadWidthPx={layout.spreadWidthPx}
				pageComment={file.pages ? discussion.header : null}
				isScroll={isScroll}
				pause={pause}
			>
				{file.pages && view && shown ? (
					<FilePages
						book={book}
						file={file.pages}
						view={view}
						page={shown.page}
						zoom={zoom}
						direction={direction}
						spreads={spreads}
						onPlan={layout.onPlan}
						onPages={onPages}
						stripEnd={stripEnd}
						pins={discussion.pins}
					/>
				) : (
					<PagePlaceholder book={book} position={position} pageCount={pageCount} file={file} />
				)}
				{endOffer}
				{file.pages && discussion.ui}
			</PageChrome>
		</>
	);
}
