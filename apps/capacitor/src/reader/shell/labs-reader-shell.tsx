import { useEffect } from "react";
import { NotFound } from "@/components/app-shell/not-found";
import { PageHeader } from "@/components/app-shell/page-header";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { holdBookText } from "@/services/book-text-holds";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { LoadStatus } from "./chapter-gate";
import { ClassicReaderButton } from "./classic-reader-button";
import { PageBookShell } from "./page-book-shell";
import { PdfPageShell } from "./pdf-page-shell";
import { TextBookShell } from "./text-book-shell";
import { useRsvpRequest } from "./use-rsvp-start";
import "../dom/reader.css";

const NOT_YET = { isReady: false, overlay: null };

const hasPdfFile = (book: Book): book is Book & { filePath: string } =>
	book.fileFormat === "pdf" && !!book.filePath;

/** The labs reader's entry point; it saves the position the legacy reader opens at. */
export default function LabsReaderShell({
	id,
	isRsvpStart = false,
	isPageView = false,
}: {
	id: string;
	isRsvpStart?: boolean;
	/** Shows a PDF's original pages instead of its text. */
	isPageView?: boolean;
}) {
	// A pull that swaps the text waits until the reader lets go; an upgrade is refused meanwhile (§17 N13b).
	useEffect(() => holdBookText(id), [id]);
	const { data: book, isPending: isBookPending } = queryHooks.useBook(id);
	const { isSyncing } = useSyncContext();
	const { theme } = useTheme();
	const rsvpRequest = useRsvpRequest(isRsvpStart);

	if (!book && !isBookPending && !isSyncing)
		return (
			<NotFound
				title="Book not found"
				message="This book is no longer in your library."
				backLabel="Back to library"
				backTo="/tabs/library"
			/>
		);
	// Which kind of view the book takes is known only from its row, so nothing of its content loads before it.
	return (
		<div
			className={`reader-theme-${theme} flex h-dvh flex-col bg-background`}
			data-testid="labs-reader"
			data-book-id={id}
		>
			{!book ? (
				<>
					<PageHeader width="text" title="" backTo="/tabs/library" />
					<ReaderAnnouncer />
					<LoadStatus chapter={NOT_YET} isError={false} isEmpty={false} />
					<ClassicReaderButton />
				</>
			) : isPageBook(book) ? (
				<PageBookShell book={book} />
			) : isPageView && hasPdfFile(book) ? (
				<PdfPageShell book={book} />
			) : (
				<TextBookShell id={id} book={book} rsvpRequest={rsvpRequest} />
			)}
		</div>
	);
}
