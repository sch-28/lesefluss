import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { Book } from "@/services/db/schema";
import { openOriginal } from "@/services/originals";
import { hasWords } from "@/services/page-books";
import { type ReaderView, setReaderView, useReaderView } from "@/services/reader-view";

const VIEW_OPTIONS = [
	{ value: "text", label: "Text" },
	{ value: "pages", label: "Pages" },
] as const satisfies readonly { value: ReaderView; label: string }[];

type PdfBook = Book & { filePath: string };

/**
 * The PDF with its kept file, or null. A just-imported PDF's file lands after the reader may
 * already hold its row, so the path is read on its own and the row is never refetched mid-read.
 */
export function usePdfWithFile(book: Book | undefined): PdfBook | null {
	const id = book?.id ?? "";
	const isPdf = book?.fileFormat === "pdf";
	const { data: keptPath } = useQuery({
		queryKey: bookKeys.filePath(id),
		queryFn: async () => (await queries.getBook(id))?.filePath ?? null,
		enabled: isPdf && !book?.filePath,
	});
	const filePath = book?.filePath ?? keptPath ?? null;
	return useMemo(
		() => (book && isPdf && filePath ? { ...book, filePath } : null),
		[book, isPdf, filePath],
	);
}

/** Whether the original file can be opened on this device; undefined while that is checked. */
export function useOriginalOnDevice(filePath: string | null): boolean | undefined {
	const [found, setFound] = useState<{ path: string; isOnDevice: boolean } | null>(null);
	useEffect(() => {
		if (!filePath) return;
		let isLive = true;
		openOriginal(filePath).then(
			(source) => isLive && setFound({ path: filePath, isOnDevice: source.size > 0 }),
			() => isLive && setFound({ path: filePath, isOnDevice: false }),
		);
		return () => {
			isLive = false;
		};
	}, [filePath]);
	if (!filePath) return false;
	return found?.path === filePath ? found.isOnDevice : undefined;
}

/** The Aa popover's "Show: Text | Pages" row; null for a book that has only one of them. */
export function useViewRow(book: Book): ReactNode {
	const withFile = usePdfWithFile(book);
	const pdf = hasWords(book) && book.wordCount > 0 ? withFile : null;
	const view = useReaderView(book.id);
	const isOnDevice = useOriginalOnDevice(pdf?.filePath ?? null);
	if (!pdf) return null;
	const isMissing = isOnDevice === false;
	return (
		<div className="flex flex-col gap-2" data-appearance-row="view">
			<span className="text-muted-foreground text-xs">
				Show{isMissing ? " · pages need the PDF on this device" : ""}
			</span>
			<SegmentedControl<ReaderView>
				aria-label="Show"
				value={isMissing ? "text" : view}
				onValueChange={(next) => setReaderView(book.id, next)}
				options={VIEW_OPTIONS}
				disabled={isOnDevice !== true}
			/>
		</div>
	);
}
