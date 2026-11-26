import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { type PagesOpenError, PagesOpenFailure } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { POSITIONS_PER_PAGE, pageOfPosition } from "../pages/page-source";
import { PageView } from "../pages/page-view";
import { PAGE_VIEW_OPEN_MARK } from "../pages/page-view-mark";
import { openPdfPages } from "../pages/pdf-pages";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { outlineOfPages } from "./outline";
import { PageChrome } from "./page-chrome";
import { PagesStatus, useReadAsText } from "./pages-status";
import { PageLinkingStatus, usePageLinking } from "./use-page-linking";

/**
 * Where each PDF's page view was, for this run of the app only. A PDF with text
 * keeps its saved position in words, which a page does not map to until the two
 * are linked, so its page view must not save one.
 */
const keptPages = new Map<string, number>();

function inMemoryWriter(bookId: string): SaveWriter {
	return {
		save: (word) => void keptPages.set(bookId, word),
		flush: () => Promise.resolve(true),
		adopt() {},
		lowered: () => false,
		dispose: () => Promise.resolve(),
	};
}

type PdfBook = Book & { filePath: string };

type Opened =
	| { status: "opening" }
	| { status: "open"; renderer: PageRenderer }
	| { status: "failed"; reason: PagesOpenError };

function usePdfPages(filePath: string): Opened {
	const [opened, setOpened] = useState<Opened>({ status: "opening" });
	useEffect(() => {
		let isLive = true;
		let renderer: PageRenderer | null = null;
		setOpened({ status: "opening" });
		if (import.meta.env.DEV) performance.mark(PAGE_VIEW_OPEN_MARK);
		openPdfPages(filePath).then(
			(pages) => {
				if (!isLive) return void pages.close();
				renderer = pages;
				setOpened({ status: "open", renderer: pages });
			},
			(err) => {
				const reason = err instanceof PagesOpenFailure ? err.reason : "unreadable";
				reportPageViewFailed(reason);
				if (isLive) setOpened({ status: "failed", reason });
			},
		);
		return () => {
			isLive = false;
			void renderer?.close();
		};
	}, [filePath]);
	return opened;
}

/** A PDF's original pages in the new reader: the dev entry `?view=pages` until the Text/Pages switch (LESE-262.4). */
export function PdfPageShell({ book }: { book: PdfBook }) {
	const opened = usePdfPages(book.filePath);
	return (
		<>
			<ReaderAnnouncer />
			{opened.status === "failed" ? (
				<PagesStatus book={book} reason={opened.reason} />
			) : opened.status === "open" ? (
				<OpenPdf book={book} renderer={opened.renderer} />
			) : (
				<PagesStatus book={book} reason={null} />
			)}
		</>
	);
}

function OpenPdf({ book, renderer }: { book: PdfBook; renderer: PageRenderer }) {
	const { isEinkMode } = useTheme();
	const linking = usePageLinking(book);
	const readAsText = useReadAsText(book);
	const { pageCount } = renderer;
	const outline = useMemo(() => outlineOfPages({ pageCount, outline: [] }), [pageCount]);
	const controller = useMemo(
		() =>
			createPositionController({
				word: keptPages.get(book.id) ?? 0,
				wordCount: pageCount * POSITIONS_PER_PAGE,
				writer: inMemoryWriter(book.id),
				detectSkims: false,
			}),
		[book.id, pageCount],
	);
	useEffect(() => () => void controller.dispose(), [controller]);
	const [position, setPosition] = useState<number | null>(null);
	const [view, setView] = useState<PagesView | null>(null);
	useEffect(() => {
		const attached = attachPagesView(controller, pageCount, setPosition);
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, pageCount]);
	const shown = position ?? 0;
	return (
		<PageChrome
			book={book}
			controller={controller}
			outline={outline}
			view={view}
			position={shown}
			pageCount={pageCount}
		>
			<PageLinkingStatus linking={linking} />
			{view && position !== null && (
				<PageView
					renderer={renderer}
					index={pageOfPosition(shown)}
					onTurn={view.turnTo}
					onMiddleTap={() => view.cue("toggle")}
					onReadAsText={readAsText}
					isEink={isEinkMode}
				/>
			)}
		</PageChrome>
	);
}
