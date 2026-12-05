import { useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { createPageZoom } from "../pages/page-zoom-store";
import { usePageEnd } from "./collection-next";
import { FilePages } from "./file-pages";
import { attachLayoutView } from "./layout-views/layout-view";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import type { PagesView } from "./layout-views/pages";
import type { StripView } from "./layout-views/strip";
import { LoadingHeader } from "./load-status";
import { PageChrome } from "./page-chrome";
import { usePageDiscussion } from "./page-discussion";
import { useBookFile } from "./use-book-file";
import { useFileHints } from "./use-file-hints";
import { useHeldSession } from "./use-held-session";
import { useDirectionHint } from "./use-page-options";
import { usePageSitting } from "./use-page-sitting";
import { usePageSpreads } from "./use-page-spreads";

/** A book of pages only: its position counts pages, and its file draws them once it is on the device or in reach in the user's storage. */
export function PageBookShell({ book, filePath }: { book: Book; filePath: string | null }) {
	const file = useBookFile(book, filePath);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	const zoom = useMemo(createPageZoom, []);
	const [view, setView] = useState<PagesView | StripView | null>(null);
	// The layout a book has not picked follows the text setting: attach once it is known, never twice.
	const settings = queryHooks.useSettings();
	const isLayoutKnown = settings.data !== undefined || settings.isError;
	const layout = usePageSpreads(book, view, shown?.page ?? null);
	const { isScroll, spreads, spread } = layout;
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
	usePageSitting(book.id, controller);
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
	if (!session || !outline || !isLayoutKnown)
		return (
			<>
				<LoadingHeader title={book.title} />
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
