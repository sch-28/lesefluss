import { Button } from "@lesefluss/ui/button";
import { LoaderCircle } from "lucide-react";
import type { Book } from "@/services/db/schema";
import { hasWords } from "@/services/page-books";
import { setReaderView } from "@/services/reader-view";
import { OPEN_FAILED_WHY, type PagesOpenError } from "../pages/page-errors";
import { useLate } from "../pages/use-late";
import { LoadingHeader } from "./load-status";

/** Shows the book's text instead of its pages, remembered for the book; null for a book without text. */
export function useReadAsText(book: Book): (() => void) | null {
	if (!hasWords(book) || book.wordCount <= 0) return null;
	return () => setReaderView(book.id, "text");
}

/** Opening pages: nothing for a quick open, a spinner once it takes long enough to notice. */
export function OpeningSpinner() {
	return useLate(true) ? (
		<LoaderCircle
			aria-label="Opening pages"
			className="size-8 animate-spin text-muted-foreground"
		/>
	) : null;
}

/** A page book's file before its first page is drawn. */
export function OpeningPages() {
	return (
		<div className="flex flex-1 items-center justify-center" data-testid="reader-pages">
			<OpeningSpinner />
		</div>
	);
}

/** A page book that is opening (`reason` null) or could not open; the reader's back stays. */
export function PagesStatus({ book, reason }: { book: Book; reason: PagesOpenError | null }) {
	const readAsText = useReadAsText(book);
	return (
		<>
			<LoadingHeader title={book.title} />
			<div
				className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
				data-testid="pages-status"
			>
				{reason === null ? (
					<OpeningSpinner />
				) : (
					<>
						<p role="alert" className="font-medium">
							These pages can't be shown.
						</p>
						<p className="text-muted-foreground text-sm">{OPEN_FAILED_WHY[reason]}</p>
						{readAsText && (
							<Button variant="outline" onClick={readAsText}>
								Read as text
							</Button>
						)}
					</>
				)}
			</div>
		</>
	);
}
