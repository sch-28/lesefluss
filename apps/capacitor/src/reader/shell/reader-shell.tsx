import { useEffect, useRef } from "react";
import { NotFound } from "@/components/app-shell/not-found";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { useReaderInputSettings } from "@/hooks/use-reader-input-settings";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { holdBookText } from "@/services/book-text-holds";
import { queryHooks } from "@/services/db/hooks";
import { isPageBook } from "@/services/page-books";
import { setReaderView, useReaderView } from "@/services/reader-view";
import { TapZones } from "@/utils/tap-zones";
import { PageBookShell } from "./page-book-shell";
import { PdfPageShell } from "./pdf-page-shell";
import { ReaderAmbience } from "./reader-ambience";
import { ReaderOpening } from "./reader-opening";
import { TextBookShell } from "./text-book-shell";
import { useJumpRequest } from "./use-jump-start";
import { useRsvpRequest } from "./use-rsvp-start";
import { useWindowPageColor } from "./use-window-page-color";
import { useBookWithFile, useOriginalOnDevice } from "./view-row";
import "../dom/reader.css";

export default function ReaderShell({
	id,
	isRsvpStart = false,
	at,
	query,
}: {
	id: string;
	isRsvpStart?: boolean;
	at?: number;
	query?: string;
}) {
	// A pull that swaps the text waits until the reader lets go; an upgrade is refused meanwhile (§17 N13b).
	useEffect(() => holdBookText(id), [id]);
	const { data: book, isPending: isBookPending } = queryHooks.useBook(id);
	const { isSyncing } = useSyncContext();
	const { theme } = useTheme();
	const shellRef = useRef<HTMLDivElement>(null);
	useWindowPageColor(shellRef, theme);
	const rsvpRequest = useRsvpRequest(isRsvpStart);
	const jumpRequest = useJumpRequest(at, query);
	const view = useReaderView(id);
	// RSVP and a jump to a word run on the text only, so either turns a PDF shown as pages to text for good.
	const isWordAsked = rsvpRequest.isPending || jumpRequest.word !== null;
	const isTextWanted = isWordAsked && view === "pages" && !!book && !isPageBook(book);
	useEffect(() => {
		if (isTextWanted) setReaderView(id, "text");
	}, [isTextWanted, id]);
	const withFile = useBookWithFile(book);
	const pdf = view === "pages" && !isTextWanted ? withFile : null;
	// A missing file keeps the choice; the book opens as text and Aa says why.
	const isOnDevice = useOriginalOnDevice(pdf?.filePath ?? null);
	const { tapZones } = useReaderInputSettings();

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
			ref={shellRef}
			className="flex h-dvh flex-col bg-background"
			data-testid="reader-shell"
			data-book-id={id}
		>
			<TapZones.Provider value={tapZones}>
				<ReaderAmbience>
					{book && isPageBook(book) ? (
						<PageBookShell
							book={book}
							filePath={withFile?.filePath ?? null}
							jumpRequest={jumpRequest}
						/>
					) : !book || (pdf && isOnDevice === undefined) ? (
						<>
							<ReaderOpening
								book={book}
								isPdfPages={book ? !!pdf : view === "pages" && !isWordAsked}
							/>
							<ReaderAnnouncer />
						</>
					) : pdf && isOnDevice ? (
						<PdfPageShell book={pdf} />
					) : (
						<TextBookShell
							id={id}
							book={book}
							rsvpRequest={rsvpRequest}
							jumpRequest={jumpRequest}
						/>
					)}
				</ReaderAmbience>
			</TapZones.Provider>
		</div>
	);
}
