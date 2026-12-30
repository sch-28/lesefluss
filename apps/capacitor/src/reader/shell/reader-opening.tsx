import { IconButton } from "@lesefluss/ui/icon-button";
import { MoreHorizontal } from "lucide-react";
import { useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { ChapterButtons } from "@/pages/reader/chapter-buttons";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import type { Book } from "@/services/db/schema";
import { isPageBook } from "@/services/page-books";
import { bookTitle } from "@/utils/entry-title";
import { ActionButton } from "./action-button";
import { loadingActions, splitActions } from "./action-list";
import { LoadStatus, useLoadingColumn } from "./load-status";
import { usePageColumns } from "./page-columns";
import { useHeaderFold } from "./use-header-fold";

type OpeningProps = {
	book: Book | null | undefined;
	/** A PDF opening as its pages; a page book needs no telling. */
	isPdfPages?: boolean;
};

const noop = () => {};
const HELD_NAV = { hasPrev: false, hasNext: false, onPrev: noop, onNext: noop };

/**
 * The loaded reader's header row with its actions held disabled and folded the
 * same way, so the first paint already has the window bar and the icons, and
 * nothing moves when the book lands.
 */
export function LoadingHeader({
	book,
	isPdfPages = false,
	hasComment = false,
}: OpeningProps & {
	/** A page book in a buddy read. */
	hasComment?: boolean;
}) {
	const ref = useRef<HTMLElement>(null);
	const isPages = isPdfPages || (!!book && isPageBook(book));
	const isSerial = !isPages && book?.seriesId != null;
	const textColumnPx = useLoadingColumn().column;
	const pageColumnPx = usePageColumns(useAppearanceSettings(), null).headerColumn;
	const columnPx = isPages ? pageColumnPx : textColumnPx;
	const actions = loadingActions({
		isPages,
		hasComment,
		hasSearch: !isPages || isPdfPages,
		isAmbienceOn: useSavedAmbience().isRunning,
	});
	const fold = useHeaderFold(ref, columnPx, actions, isSerial);
	return (
		<PageHeader
			ref={ref}
			width="text"
			columnWidth={`${columnPx}px`}
			title={book ? bookTitle(book) : ""}
			isTitleHidden={fold.isTitleHidden}
			isPacked
			isWindowBar
			backTo="/tabs/library"
			left={isSerial && fold.hasArrows && <ChapterButtons {...HELD_NAV} />}
			right={
				<>
					{splitActions(actions, fold).inHeader.map((action) => (
						<ActionButton key={action.id} action={action} />
					))}
					<IconButton aria-label="More" disabled>
						<MoreHorizontal />
					</IconButton>
				</>
			}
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
