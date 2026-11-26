import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { PagePlaceholder } from "../pages/page-placeholder";
import { pageSourceFor } from "../pages/page-source";
import { wholePages } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { outlineOfPages } from "./outline";
import { PageChrome } from "./page-chrome";
import { useHeldSession } from "./use-held-session";

/** The pages kind: the reader's chrome over a placeholder until a page book's own renderer exists. */
export function PageBookShell({ book }: { book: Book }) {
	const session = useHeldSession(`${book.id}:${book.contentRev}:pages`, book, () => ({
		pages: () => pageSourceFor(book),
	}));
	const [position, setPosition] = useState<number | null>(null);
	const [view, setView] = useState<PagesView | null>(null);
	const pageCount = session?.pages.pageCount ?? 0;
	const controller = session?.controller;
	useEffect(() => {
		if (!controller) return;
		const attached = attachPagesView(controller, wholePages(pageCount), {
			onShow: (shown) => setPosition(shown.position),
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, pageCount]);
	const outline = useMemo(() => session && outlineOfPages(session.pages), [session]);
	if (!session || !outline)
		return (
			<>
				<PageHeader width="text" title={book.title} backTo="/tabs/library" />
				<ReaderAnnouncer />
			</>
		);
	const shown = position ?? 0;
	return (
		<>
			<ReaderAnnouncer />
			<PageChrome
				book={book}
				controller={session.controller}
				outline={outline}
				view={view}
				position={shown}
				pageCount={pageCount}
			>
				<PagePlaceholder position={shown} pageCount={pageCount} />
			</PageChrome>
		</>
	);
}
