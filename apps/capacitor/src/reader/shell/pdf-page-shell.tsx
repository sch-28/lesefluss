import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import type { Book } from "@/services/db/schema";
import { pageAnchorOf, setPageAnchor } from "@/services/reader-view";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { type PagesOpenError, PagesOpenFailure } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { PageView } from "../pages/page-view";
import { PAGE_VIEW_OPEN_MARK } from "../pages/page-view-mark";
import { openPdfPages } from "../pages/pdf-pages";
import { linkedPages, outlineOfLinkedPdf, type ShownPage } from "./layout-views/page-positions";
import { attachPagesView, type PagesView } from "./layout-views/pages";
import { PageChrome } from "./page-chrome";
import { PageLinkingStatus } from "./page-linking-status";
import { PagesStatus, useReadAsText } from "./pages-status";
import { UnlinkedNote } from "./unlinked-note";
import { useHeldSession } from "./use-held-session";
import { usePageLinking } from "./use-page-linking";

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

/** A PDF's original pages in the new reader, on the same saved position as its text. */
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
	const { linking, map } = usePageLinking(book);
	const readAsText = useReadAsText(book);
	const session = useHeldSession(`${book.id}:${book.contentRev}:pdf-pages`, book, () => ({
		pdfWords: book.wordCount,
	}));
	const { pageCount } = renderer;
	// While linking, the pages show unlinked, so nothing saves until the map places them.
	const isLinking = linking !== null;
	const positions = useMemo(
		() => (map === undefined && !isLinking ? null : linkedPages(pageCount, map ?? null)),
		[pageCount, map, isLinking],
	);
	const outline = useMemo(
		() => outlineOfLinkedPdf(book.wordCount, map ?? null),
		[book.wordCount, map],
	);
	const controller = session?.controller;
	const [shown, setShown] = useState<ShownPage | null>(null);
	const [view, setView] = useState<PagesView | null>(null);
	useEffect(() => {
		if (!controller || !positions) return;
		const attached = attachPagesView(controller, positions, {
			onShow: setShown,
			onLocal: (anchor) => setPageAnchor(book.id, anchor),
			resumeAt: pageAnchorOf(book.id),
		});
		setView(attached);
		return () => {
			attached.detach();
			setView(null);
		};
	}, [controller, positions, book.id]);
	const start = shown && positions?.startOf(shown.page);
	const here = useMemo(
		() =>
			shown?.kept != null && start != null
				? { nth: shown.kept - start, tokenizerVersion: book.tokenizerVersion }
				: null,
		[shown, start, book.tokenizerVersion],
	);
	if (!controller) return <PagesStatus book={book} reason={null} />;
	return (
		<PageChrome
			book={book}
			controller={controller}
			outline={outline}
			view={view}
			position={shown?.position ?? 0}
			pageCount={pageCount}
		>
			<PageLinkingStatus linking={linking} />
			{view && shown && !shown.isLinked && !isLinking && <UnlinkedNote bookId={book.id} />}
			{view && shown && (
				<PageView
					renderer={renderer}
					index={shown.page}
					onTurn={view.turnTo}
					onMiddleTap={() => view.cue("toggle")}
					onReadAsText={readAsText}
					isEink={isEinkMode}
					here={here}
				/>
			)}
		</PageChrome>
	);
}
