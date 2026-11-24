import { type ReactNode, useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useElementWidth } from "@/hooks/use-element-width";
import {
	headerRowWidthPx,
	isReaderHeaderNarrow,
	isReaderTitleHidden,
} from "@/pages/reader/header-width";
import { LeaveFullscreenButton } from "@/pages/reader/leave-fullscreen-button";
import type { Book } from "@/services/db/schema";
import { ReaderHeaderActions } from "./reader-header-actions";
import { ReaderMenu } from "./reader-menu";
import type { Playback } from "./use-playback";

export type HeaderProps = {
	book: Book;
	isReady: boolean;
	playback: Playback;
	bookmark: { isOnScreen: boolean; toggle: () => void };
	fullscreen: { isOn: boolean; toggle: () => void } | null;
	quickRsvp: { isAttached: boolean; open: () => void };
	appearance: { isOpen: boolean; setOpen: (open: boolean) => void };
	onSearch: () => void;
	onContents: () => void;
	/** Listen and Bookmark move into ⋯ on a narrow row, the RSVP switch too when the title would have no room. */
	fold: { isNarrow: boolean; isTight: boolean };
};

type Props = Omit<HeaderProps, "fold"> & {
	columnPx: number;
	/** A web serial's previous and next chapter, after Back as on the classic reader. */
	seriesNav: ReactNode;
};

/**
 * The classic reader's header row on the text column. Measured in rem, so large
 * system text folds icons into ⋯ and, with no room left, hides the title; on touch
 * the ⋯ sheet's header still names the book.
 */
export function ReaderHeader({ columnPx, seriesNav, ...props }: Props) {
	const ref = useRef<HTMLElement>(null);
	const size = {
		widthPx: headerRowWidthPx(useElementWidth(ref), columnPx),
		remPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
		hasSeriesNav: seriesNav != null,
	};
	const fold = { isNarrow: isReaderHeaderNarrow(size), isTight: isReaderTitleHidden(size) };
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={props.book.title}
			isTitleHidden={fold.isTight}
			backTo="/tabs/library"
			left={seriesNav}
			right={
				<>
					<ReaderHeaderActions {...props} fold={fold} />
					{props.fullscreen?.isOn && <LeaveFullscreenButton onLeave={props.fullscreen.toggle} />}
					<ReaderMenu {...props} fold={fold} />
				</>
			}
		/>
	);
}
