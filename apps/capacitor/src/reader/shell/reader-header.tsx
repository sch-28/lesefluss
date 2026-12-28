import { type ReactNode, useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useElementWidth } from "@/hooks/use-element-width";
import { headerRowWidthPx, readerHeaderFold } from "@/pages/reader/header-width";
import { LeaveFullscreenButton } from "@/pages/reader/leave-fullscreen-button";
import type { Book } from "@/services/db/schema";
import { bookTitle } from "@/utils/entry-title";
import type { PageDrawing } from "../pages/marks/page-drawing";
import { useAmbienceButtonRoom } from "./ambience-button";
import { DrawHeaderActions } from "./draw-header-actions";
import type { PageCommentControl } from "./page-comment-button";
import { ReaderHeaderActions } from "./reader-header-actions";
import { ReaderMenu } from "./reader-menu";
import type { WordControls } from "./word-actions";

export type HeaderProps = {
	book: Book;
	isReady: boolean;
	words: WordControls | null;
	/** A PDF shown as pages: its text search. A view of words has its own in `words`. */
	onSearch?: (() => void) | null;
	fullscreen: { isOn: boolean; toggle: () => void } | null;
	appearance: { isOpen: boolean; setOpen: (open: boolean) => void };
	/** Null for a book with nothing to list. */
	onContents: (() => void) | null;
	/** A page book's ribbon, which marks the page shown; null in every other view. */
	pageBookmark?: { isOnScreen: boolean; toggle: (() => void) | null } | null;
	/** A page book in a buddy read: picks a spot on the shown page to comment on. */
	pageComment?: PageCommentControl | null;
	drawing?: PageDrawing | null;
	/** Listen and Bookmark move into ⋯ on a narrow row, the RSVP switch too when the title would have no room. */
	fold: { isNarrow: boolean; isTight: boolean };
	isWide?: boolean;
};

type Props = Omit<HeaderProps, "fold"> & {
	title?: ReactNode;
	columnPx: number;
	/** A web serial's previous and next chapter, after Back. */
	seriesNav: ReactNode;
	onBack: () => void;
};

/** The header row on the text column. Measured in rem, so large system text folds icons into ⋯
 *  and, with no room left, hides the title; on touch the ⋯ sheet's header still names the book. */
export function ReaderHeader({ title, columnPx, seriesNav, onBack, ...props }: Props) {
	const ref = useRef<HTMLElement>(null);
	const size = {
		widthPx: headerRowWidthPx(useElementWidth(ref), columnPx),
		remPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
		hasSeriesNav: seriesNav != null,
	};
	const fold = readerHeaderFold(size);
	useAmbienceButtonRoom(!fold.isNarrow);
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={title ?? bookTitle(props.book)}
			isTitleHidden={fold.isTight}
			isPacked
			onBack={props.drawing?.isOn ? props.drawing.done : onBack}
			left={seriesNav}
			isWindowBar
			right={
				props.drawing?.isOn ? (
					<DrawHeaderActions drawing={props.drawing} />
				) : (
					<>
						<ReaderHeaderActions {...props} fold={fold} />
						{props.fullscreen?.isOn && <LeaveFullscreenButton onLeave={props.fullscreen.toggle} />}
						<ReaderMenu {...props} fold={fold} />
					</>
				)
			}
		/>
	);
}
