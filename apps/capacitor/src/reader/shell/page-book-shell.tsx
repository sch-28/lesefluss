import { useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { usePageLayout } from "@/services/page-layout";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import type { Direction } from "../pages/page-zoom";
import { createPageZoom } from "../pages/page-zoom-store";
import { FilePages } from "./file-pages";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { attachStripView, type StripView } from "./layout-views/strip";
import { LoadingHeader } from "./load-status";
import { outlineOfPages } from "./outline";
import { PageChrome } from "./page-chrome";
import { useHeldSession } from "./use-held-session";
import { useDirectionHint } from "./use-page-options";
import { usePageSitting } from "./use-page-sitting";

/** A book of pages only: its position counts pages, and its file draws them once it is on the device. */
export function PageBookShell({ book, filePath }: { book: Book; filePath: string | null }) {
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	const zoom = useMemo(createPageZoom, []);
	const [view, setView] = useState<PagesView | StripView | null>(null);
	const isScroll = usePageLayout(book.id) === "scroll";
	const [hint, setHint] = useState<Direction | undefined>();
	const direction = useDirectionHint(book, hint);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	const positions = useMemo(() => wholePages(pageCount), [pageCount]);
	usePageSitting(book.id, controller);
	useEffect(() => {
		if (!controller) return;
		// A switch of layout attaches the other view at the kept place: nothing is saved.
		const attached = isScroll
			? attachStripView(controller, positions, { onShow: setShown })
			: attachPagesView(controller, positions, { onShow: setShown });
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, isScroll]);
	const outline = useMemo(() => session && outlineOfPages(session.pages), [session]);
	if (!session || !outline)
		return (
			<>
				<LoadingHeader title={book.title} />
				<ReaderAnnouncer />
			</>
		);
	return (
		<>
			<ReaderAnnouncer />
			<PageChrome
				book={book}
				controller={session.controller}
				outline={outline}
				view={view}
				position={shown?.position ?? 0}
				page={shown?.page ?? 0}
				pageOf={positions.pageOf}
				pageCount={pageCount}
				zoom={isScroll ? null : zoom}
				direction={isScroll ? "ltr" : direction}
			>
				{filePath && view && shown ? (
					<FilePages
						book={book}
						filePath={filePath}
						view={view}
						page={shown.page}
						zoom={zoom}
						direction={direction}
						onHint={setHint}
					/>
				) : (
					<PagePlaceholder
						book={book}
						position={shown?.position ?? 0}
						pageCount={pageCount}
						fileMissing={!filePath}
					/>
				)}
			</PageChrome>
		</>
	);
}
