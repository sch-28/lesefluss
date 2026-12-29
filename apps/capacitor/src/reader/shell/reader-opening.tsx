import { useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useElementWidth } from "@/hooks/use-element-width";
import { ChapterButtons } from "@/pages/reader/chapter-buttons";
import { headerRowWidthPx, readerHeaderFold } from "@/pages/reader/header-width";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { bookTitle } from "@/utils/entry-title";
import { LoadStatus, useLoadingColumn } from "./load-status";
import { LoadingActions } from "./loading-actions";
import { usePageColumns } from "./page-columns";

type OpeningProps = {
	book: Book | null | undefined;
	/** A PDF opening as its pages; a page book needs no telling. */
	isPdfPages?: boolean;
};

const noop = () => {};

/**
 * The loaded reader's header row with its actions held disabled and folded the
 * same way, so the first paint already has the window bar and the icons, and
 * nothing moves when the book lands.
 */
export function LoadingHeader({ book, isPdfPages = false }: OpeningProps) {
	const ref = useRef<HTMLElement>(null);
	const isPages = isPdfPages || (!!book && isPageBook(book));
	const isSerial = !isPages && book?.seriesId != null;
	const textColumnPx = useLoadingColumn().column;
	const pageColumnPx = usePageColumns(useAppearanceSettings(), null).headerColumn;
	const columnPx = isPages ? pageColumnPx : textColumnPx;
	const size = {
		widthPx: headerRowWidthPx(useElementWidth(ref), columnPx),
		remPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
		hasSeriesNav: isSerial,
	};
	const fold = readerHeaderFold(size);
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={book ? bookTitle(book) : ""}
			isTitleHidden={fold.isTight}
			isPacked
			isWindowBar
			backTo="/tabs/library"
			left={
				isSerial && <ChapterButtons hasPrev={false} hasNext={false} onPrev={noop} onNext={noop} />
			}
			right={<LoadingActions isPages={isPages} fold={fold} />}
		/>
	);
}

const NOT_YET = { isReady: false, overlay: null };

/** The reader before its view is known: the full header row, and the text skeleton unless pages will open. */
export function ReaderOpening({ book, isPdfPages = false }: OpeningProps) {
	return (
		<>
			<LoadingHeader book={book} isPdfPages={isPdfPages} />
			{!isPdfPages && !(book && isPageBook(book)) && (
				<LoadStatus chapter={NOT_YET} isError={false} isEmpty={false} />
			)}
		</>
	);
}
