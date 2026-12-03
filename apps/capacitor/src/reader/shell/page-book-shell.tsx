import { useCallback, useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { usePageLayout } from "@/services/page-layout";
import type { SpreadPlan } from "../pages/layout/spread-plan";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { createPageZoom } from "../pages/page-zoom-store";
import { usePageEnd } from "./collection-next";
import { FilePages } from "./file-pages";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { attachStripView, type StripView } from "./layout-views/strip";
import { LoadingHeader } from "./load-status";
import { PageChrome } from "./page-chrome";
import { usePageDiscussion } from "./page-discussion";
import { useBookFile } from "./use-book-file";
import { useFileHints } from "./use-file-hints";
import { useHeldSession } from "./use-held-session";
import { pageOptionsOf, useDirectionHint } from "./use-page-options";
import { usePageSitting } from "./use-page-sitting";

/** A book of pages only: its position counts pages, and its file draws them once it is on the device or in reach in the user's storage. */
export function PageBookShell({ book, filePath }: { book: Book; filePath: string | null }) {
	const file = useBookFile(book, filePath);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	const zoom = useMemo(createPageZoom, []);
	const [view, setView] = useState<PagesView | StripView | null>(null);
	const layout = usePageLayout(book.id);
	const isScroll = layout === "scroll";
	const [shownPlan, setShownPlan] = useState<{ plan: SpreadPlan | null; widthPx: number | null }>();
	const plan = shownPlan?.plan ?? null;
	const options = pageOptionsOf(book);
	const spreads = useMemo(() => {
		if (layout !== "double") return null;
		return { coverAlone: options.coverAlone, offset: options.offset ?? false };
	}, [layout, options.coverAlone, options.offset]);
	const { shownPages, hint, onPages, outline } = useFileHints(session?.pages);
	const direction = useDirectionHint(book, hint);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	const positions = useMemo(() => wholePages(pageCount), [pageCount]);
	const pageEnd = usePageEnd(book, view, controller, positions, isScroll ? "strip" : "pages");
	const { pastEnd, ui: endOffer, stripEnd } = pageEnd;
	const spread = spreads && plan && shown ? plan.spreadOf(shown.page) : null;
	const shownPagesList = useMemo(
		() => (spread ?? (shown ? [shown.page] : [])) as number[],
		[spread, shown],
	);
	const discussion = usePageDiscussion({ book, session, shownPages: shownPagesList });
	usePageSitting(book.id, controller);
	useEffect(() => {
		if (!controller) return;
		// A switch of layout attaches the other view at the kept place: nothing is saved.
		const attached = isScroll
			? attachStripView(controller, positions, { onShow: setShown })
			: attachPagesView(controller, positions, { onShow: setShown, pastEnd });
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, isScroll, pastEnd]);
	useEffect(() => {
		if (view && "setSpreads" in view) view.setSpreads(spreads ? plan : null);
	}, [view, plan, spreads]);
	const onPlan = useCallback(
		(next: SpreadPlan | null, widthPx: number | null) => setShownPlan({ plan: next, widthPx }),
		[],
	);
	if (!session || !outline)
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
				spreadWidthPx={spreads && plan && !isScroll ? shownPlan?.widthPx : null}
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
						onPlan={onPlan}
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
