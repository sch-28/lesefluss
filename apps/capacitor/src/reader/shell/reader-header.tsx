import { type ReactNode, useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ChapterButtons, type ChapterNav } from "@/pages/reader/chapter-buttons";
import { LeaveFullscreenButton } from "@/pages/reader/leave-fullscreen-button";
import type { Book } from "@/services/db/schema";
import { bookTitle } from "@/utils/entry-title";
import type { PageDrawing } from "../pages/marks/page-drawing";
import { splitActions } from "./action-list";
import { useAmbienceButtonRoom } from "./ambience-action";
import { DrawHeaderActions } from "./draw-header-actions";
import { ReaderHeaderActions } from "./reader-header-actions";
import { ReaderMenu } from "./reader-menu";
import { useHeaderFold } from "./use-header-fold";
import { useReaderActions } from "./use-reader-actions";
import type { WordControls } from "./word-actions";

/** Not ready until the pages are there to pick a spot on. */
export type PageCommentControl = { isPlacing: boolean; toggle: () => void; isReady: boolean };

export type HeaderProps = {
	book: Book;
	isReady: boolean;
	words: WordControls | null;
	/** A PDF shown as pages: its text search, null until it can open; undefined for a book without one. */
	onSearch?: (() => void) | null;
	fullscreen: { isOn: boolean; toggle: () => void } | null;
	appearance: { isOpen: boolean; setOpen: (open: boolean) => void };
	/** Null while there is nothing to list. */
	onContents: (() => void) | null;
	/** A page book's ribbon, which marks the page shown; null in every other view. */
	pageBookmark?: { isOnScreen: boolean; toggle: (() => void) | null } | null;
	/** A page book in a buddy read: picks a spot on the shown page to comment on. */
	pageComment?: PageCommentControl | null;
	drawing?: PageDrawing | null;
	isWide?: boolean;
	title?: ReactNode;
	columnPx: number;
	/** A web serial's previous and next chapter, after Back. */
	chapterNav: ChapterNav | null;
	onBack: () => void;
};

/** The header row on the text column. What it has no room for is in ⋯, whose sheet on touch
 *  still names the book when the title gives way too. */
export function ReaderHeader(props: HeaderProps) {
	const { book, chapterNav, columnPx, drawing, fullscreen } = props;
	const ref = useRef<HTMLElement>(null);
	const isFullscreen = !!fullscreen?.isOn;
	const actions = useReaderActions(props);
	const fold = useHeaderFold(ref, columnPx, actions, !!chapterNav, isFullscreen ? 1 : 0);
	const { inHeader, inMenu } = splitActions(actions, fold);
	const hasLeaveIcon = isFullscreen && fold.hasExtras;
	useAmbienceButtonRoom(inHeader.some(({ id }) => id === "ambience"));
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={props.title ?? bookTitle(book)}
			isTitleHidden={fold.isTitleHidden}
			isPacked
			onBack={drawing?.isOn ? drawing.done : props.onBack}
			left={chapterNav && fold.hasArrows && <ChapterButtons {...chapterNav} />}
			isWindowBar
			right={
				drawing?.isOn ? (
					<DrawHeaderActions drawing={drawing} />
				) : (
					<>
						{hasLeaveIcon && <LeaveFullscreenButton onLeave={fullscreen.toggle} />}
						<ReaderHeaderActions {...props} actions={inHeader} />
						<ReaderMenu
							{...props}
							actions={inMenu}
							hasLeaveIcon={hasLeaveIcon}
							chapterNav={fold.hasArrows ? null : chapterNav}
						/>
					</>
				)
			}
		/>
	);
}
