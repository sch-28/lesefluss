import type { CSSProperties } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { ReaderSkeleton } from "@/pages/reader/reader-skeleton";
import type { useChapterGate } from "./chapter-gate";
import { chromeColumn } from "./chrome-column";
import { ClassicReaderButton } from "./classic-reader-button";
import { SlowOpenEscape } from "./slow-open-escape";

type StatusProps = {
	chapter: ReturnType<typeof useChapterGate>;
	isError: boolean;
	isEmpty: boolean;
};

/**
 * What the reader shows until the book can be laid out: while it opens, the
 * classic reader's skeleton in the text's place, so nothing moves when it lands.
 */
export function LoadStatus({ chapter, isError, isEmpty }: StatusProps) {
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
				<SlowOpenEscape />
			</div>
		);
	return (
		<>
			{chapter.overlay ?? (
				<p className="flex-1 px-4 py-6 text-muted-foreground text-sm" role="status">
					{isError ? "This book's text could not be loaded." : "This book has no text to show."}
				</p>
			)}
			<ClassicReaderButton />
		</>
	);
}

/** The loaded reader's header row, empty of actions, so its back and title stay put when the book lands. */
export function LoadingHeader({ title }: { title: string }) {
	return (
		<PageHeader
			width="text"
			columnWidth={`${useLoadingColumn().column}px`}
			title={title}
			isPacked
			backTo="/tabs/library"
		/>
	);
}

/** The loaded reader's columns (`chromeColumn`), the reader then spanning the window. */
function useLoadingColumn() {
	return chromeColumn(useAppearanceSettings(), window.innerWidth, false);
}
