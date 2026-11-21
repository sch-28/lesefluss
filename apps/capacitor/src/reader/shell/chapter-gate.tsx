import { useChapterFetch } from "@/pages/reader/chapter-fetch";
import { ChapterStateOverlay } from "@/pages/reader/chapter-state-overlay";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";

/** A web serial's chapter is fetched when it is opened, as on the classic reader; a book is always ready. */
export function useChapterGate(book: Book | undefined) {
	const state = useChapterFetch(book);
	const { data: series } = queryHooks.useSeries(book?.seriesId);
	const overlay =
		state.kind === "locked" ? (
			<ChapterStateOverlay status="locked" />
		) : state.kind === "error" ? (
			<ChapterStateOverlay
				status="error"
				reason={state.reason}
				provider={series?.provider}
				onRetry={state.retry}
			/>
		) : null;
	return { isReady: state.kind === "ready", overlay };
}

type StatusProps = {
	chapter: ReturnType<typeof useChapterGate>;
	isError: boolean;
	isEmpty: boolean;
};

/** What the reader shows until the book can be laid out. */
export function LoadStatus({ chapter, isError, isEmpty }: StatusProps) {
	if (chapter.overlay) return chapter.overlay;
	return (
		<p className="flex-1 px-4 py-6 text-muted-foreground text-sm" role="status">
			{isError
				? "This book's text could not be loaded."
				: isEmpty && chapter.isReady
					? "This book has no text to show."
					: "Loading…"}
		</p>
	);
}
