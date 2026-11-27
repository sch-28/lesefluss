import { useEffect, useMemo, useState } from "react";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { createPageZoom } from "../pages/page-zoom-store";
import { type ShownPage, wholePages } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { LoadingHeader } from "./load-status";
import { outlineOfPages } from "./outline";
import { PageChrome } from "./page-chrome";
import { useHeldSession } from "./use-held-session";

/** The pages kind: the reader's chrome over a placeholder until a page book's own renderer exists. */
export function PageBookShell({ book }: { book: Book }) {
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [shown, setShown] = useState<ShownPage | null>(null);
	const zoom = useMemo(createPageZoom, []);
	const [view, setView] = useState<PagesView | null>(null);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	const positions = useMemo(() => wholePages(pageCount), [pageCount]);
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
				<PagePlaceholder position={shown?.position ?? 0} pageCount={pageCount} />
			</PageChrome>
		</>
	);
}
