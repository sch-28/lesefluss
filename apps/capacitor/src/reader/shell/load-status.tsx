import type { CSSProperties } from "react";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { ReaderSkeleton } from "@/pages/reader/reader-skeleton";
import type { useChapterGate } from "./chapter-gate";
import { chromeColumn } from "./chrome-column";
import { ReaderPaneSlot } from "./reader-pane";
import { useReaderPane } from "./reader-pane-prefs";

type StatusProps = {
	chapter: ReturnType<typeof useChapterGate>;
	isError: boolean;
	isEmpty: boolean;
};

/**
 * What the reader shows until the book can be laid out: while it opens, the
 * reader's skeleton in the text's place, so nothing moves when it lands.
 */
export function LoadStatus(props: StatusProps) {
	return (
		<div className="flex min-h-0 flex-1">
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<TextStatus {...props} />
			</div>
			<ReaderPaneSlot pane={useReaderPane()} />
		</div>
	);
}

function TextStatus({ chapter, isError, isEmpty }: StatusProps) {
	const column = useLoadingColumn().textColumn;
	const isEmptyBook = isEmpty && chapter.isReady;
	if (!chapter.overlay && !isError && !isEmptyBook)
		return (
			<div
				className="relative min-h-0 flex-1"
				role="status"
				style={{ "--reader-column": `${column}px` } as CSSProperties}
			>
				<span className="sr-only">Opening the book</span>
				<ReaderSkeleton />
			</div>
		);
	return (
		chapter.overlay ?? (
			<p className="flex-1 px-4 py-6 text-muted-foreground text-sm" role="status">
				{isError ? "This book's text could not be loaded." : "This book has no text to show."}
			</p>
		)
	);
}

/** The loaded reader's columns (`chromeColumn`): the header's spans the window, the text's ends at the side pane. */
export function useLoadingColumn() {
	const appearance = useAppearanceSettings();
	const { roomPx } = useReaderPane();
	const { column } = chromeColumn(appearance, window.innerWidth, false);
	const { textColumn } = chromeColumn(appearance, window.innerWidth - roomPx, false);
	return { column, textColumn };
}
