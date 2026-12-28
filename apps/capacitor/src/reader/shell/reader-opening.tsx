import { IconButton } from "@lesefluss/ui/icon-button";
import { AudioWaveform, Bookmark, Headphones, MoreHorizontal, Zap } from "lucide-react";
import { useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useElementWidth } from "@/hooks/use-element-width";
import {
	headerRowWidthPx,
	isReaderHeaderNarrow,
	isReaderTitleHidden,
} from "@/pages/reader/header-width";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { bookTitle } from "@/utils/entry-title";
import { LoadStatus, useLoadingColumn } from "./load-status";

/**
 * The loaded reader's header row with its actions held disabled and folded the
 * same way, so the first paint already has the window bar and the icons, and
 * nothing moves when the book lands.
 */
export function LoadingHeader({ book }: { book: Book | null | undefined }) {
	const ref = useRef<HTMLElement>(null);
	const columnPx = useLoadingColumn().column;
	const size = {
		widthPx: headerRowWidthPx(useElementWidth(ref), columnPx),
		remPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
		hasSeriesNav: false,
	};
	const isNarrow = isReaderHeaderNarrow(size);
	const isTight = isReaderTitleHidden(size);
	const hasWords = !(book && isPageBook(book));
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={book ? bookTitle(book) : ""}
			isTitleHidden={isTight}
			isPacked
			isWindowBar
			backTo="/tabs/library"
			right={
				<>
					<IconButton aria-label="Appearance" disabled>
						<span aria-hidden className="font-semibold text-base leading-none">
							Aa
						</span>
					</IconButton>
					{hasWords && IS_READ_ALOUD_SUPPORTED && !isNarrow && (
						<IconButton aria-label="Listen" disabled>
							<Headphones />
						</IconButton>
					)}
					{!isNarrow && (
						<IconButton aria-label="Ambient sound" disabled>
							<AudioWaveform />
						</IconButton>
					)}
					{hasWords && !isTight && (
						<IconButton aria-label="Switch to RSVP reader" disabled>
							<Zap />
						</IconButton>
					)}
					{(!hasWords || !isNarrow) && (
						<IconButton aria-label="Bookmark" disabled>
							<Bookmark />
						</IconButton>
					)}
					<IconButton aria-label="More" disabled>
						<MoreHorizontal />
					</IconButton>
				</>
			}
		/>
	);
}

const NOT_YET = { isReady: false, overlay: null };

/** The reader before its book row is known: the full header row, and the text skeleton unless it is a page book. */
export function ReaderOpening({ book }: { book: Book | null | undefined }) {
	return (
		<>
			<LoadingHeader book={book} />
			{!(book && isPageBook(book)) && (
				<LoadStatus chapter={NOT_YET} isError={false} isEmpty={false} />
			)}
		</>
	);
}
