import { Button } from "@lesefluss/ui/button";
import { useRouter } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import type { Book } from "@/services/db/schema";
import type { PagesOpenError } from "../pages/page-renderer";
import { useLate } from "../pages/use-late";

const WHY: Record<PagesOpenError, string> = {
	"too-large": "The file is too large to show as pages.",
	encrypted: "The file is protected with a password.",
	damaged: "The file is damaged.",
	unreadable: "The file could not be read.",
};

/** Opens the book's text in the reader; null for a book without text. */
export function useReadAsText(book: Book): (() => void) | null {
	const router = useRouter();
	if (book.wordCount <= 0) return null;
	return () => void router.navigate({ to: "/tabs/reader/$id", params: { id: book.id } });
}

/** A page book that is opening (`reason` null) or could not open; the reader's back stays. */
export function PagesStatus({ book, reason }: { book: Book; reason: PagesOpenError | null }) {
	const readAsText = useReadAsText(book);
	const isSlow = useLate(reason === null);
	const { fontSize, margin } = useAppearanceSettings();
	return (
		<>
			<PageHeader
				width="text"
				columnWidth={`${readerColumnWidthPx(fontSize, margin)}px`}
				title={book.title}
				backTo="/tabs/library"
			/>
			<div
				className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
				data-testid="pages-status"
			>
				{reason === null ? (
					isSlow && (
						<LoaderCircle
							aria-label="Opening pages"
							className="size-8 animate-spin text-muted-foreground"
						/>
					)
				) : (
					<>
						<p role="alert" className="font-medium">
							These pages can't be shown.
						</p>
						<p className="text-muted-foreground text-sm">{WHY[reason]}</p>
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
