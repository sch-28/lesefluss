import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { usePageFit } from "@/services/page-fit";
import { OPEN_FAILED_WHY } from "../pages/page-errors";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { PageView } from "../pages/page-view";
import { createPageZoom, type PageZoomStore } from "../pages/page-zoom-store";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { LoadingHeader } from "./load-status";
import { outlineOfPages } from "./outline";
import { PageChrome } from "./page-chrome";
import { useBookPages } from "./use-book-pages";
import { useHeldSession } from "./use-held-session";
import { usePageSitting } from "./use-page-sitting";

/** A book of pages only: its position counts pages, and its file draws them once it is on the device. */
export function PageBookShell({ book, filePath }: { book: Book; filePath: string | null }) {
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	const zoom = useMemo(createPageZoom, []);
	const [view, setView] = useState<PagesView | null>(null);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	const positions = useMemo(() => wholePages(pageCount), [pageCount]);
	usePageSitting(book.id, controller);
	useEffect(() => {
		if (!controller) return;
		const attached = attachPagesView(controller, positions, { onShow: setShown });
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions]);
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
				zoom={zoom}
			>
				{filePath && view && shown ? (
					<FilePages book={book} filePath={filePath} view={view} page={shown.page} zoom={zoom} />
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

type FilePagesProps = {
	book: Book;
	filePath: string;
	view: PagesView;
	page: number;
	zoom: PageZoomStore;
};

function FilePages({ book, filePath, view, page, zoom }: FilePagesProps) {
	const { isEinkMode } = useTheme();
	const opened = useBookPages(filePath, book);
	const fit = usePageFit(book.id);
	if (opened.status === "failed")
		return (
			<p role="alert" className="m-auto p-6 text-center text-muted-foreground text-sm">
				These pages can't be shown. {OPEN_FAILED_WHY[opened.reason]}
			</p>
		);
	if (opened.status !== "open") return <div className="flex-1" data-testid="labs-reader-pages" />;
	return (
		<PageView
			renderer={opened.renderer}
			index={page}
			onTurn={view.turnTo}
			onMiddleTap={() => view.cue("toggle")}
			onReadAsText={null}
			isEink={isEinkMode}
			zoom={zoom}
			fit={fit}
		/>
	);
}
