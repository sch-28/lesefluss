import { Check } from "lucide-react";
import type React from "react";
import { useId } from "react";
import { CopyAccessBadge } from "@/components/connectors/copy-access";
import { bookTitle } from "@/utils/entry-title";
import BookCover from "../../components/book-cover";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import { DeviceBadge } from "../../components/device-sync";
import type { Book } from "../../services/db/schema";
import {
	BookFieldLines,
	type CardFieldId,
	type CardFieldValues,
	type CardStatus,
	DEFAULT_CARD_FIELDS,
	useCardStatus,
} from "./card-fields";
import CardMoreButton from "./card-more-button";
import { SyncExcludedBadge } from "./sync-excluded-badge";
import { useLongPress } from "./use-long-press";

type BookListItemProps = {
	book: Book;
	cover: string | undefined;
	status: CardStatus;
	onOpen: () => void;
	onMenu: () => void;
	/** Selection mode is active: a tap picks this book instead of opening it. */
	selectable?: boolean;
	selected?: boolean;
	onToggle?: () => void;
	/** A click with Shift, Ctrl or Cmd held: range and toggle selection. */
	onModifiedClick?: (e: React.MouseEvent) => void;
	/** Starts selection; without it a long press opens the menu. */
	onLongPress?: () => void;
	/** Mouse drag onto a sidebar collection; the library's grid sets the drag data. */
	draggable?: boolean;
	/** The book's #N in its series, from the series collection. */
	seriesNumber?: number | null;
	/** "In <collection> #N" for a book a card collection hides from the plain library list. */
	inCollection?: string | null;
	/** The card fields picked for the list, and their text values. */
	fields?: readonly CardFieldId[];
	values?: CardFieldValues;
};

const BookListItem: React.FC<BookListItemProps> = ({
	book,
	cover,
	status,
	onOpen,
	onMenu,
	selectable = false,
	selected = false,
	onToggle,
	onModifiedClick,
	onLongPress,
	draggable = false,
	seriesNumber = null,
	inCollection = null,
	fields = DEFAULT_CARD_FIELDS.list,
	values,
}) => {
	const shownStatus = useCardStatus(book, status);
	const handlers = useLongPress({
		onTap: (e) => {
			if (onModifiedClick && (e.shiftKey || e.ctrlKey || e.metaKey)) onModifiedClick(e);
			else (selectable ? (onToggle ?? onOpen) : onOpen)();
		},
		onMenu: () => {
			if (!selectable) onMenu();
		},
		onLongPress,
		enabled: !!onLongPress || !selectable,
	});
	const detailsId = useId();
	const showsAuthor = fields.includes("author");
	const badge =
		seriesNumber === null ? null : (
			<span data-testid="series-number-badge" className="font-semibold tabular-nums">
				{formatSeriesNumber(seriesNumber)}
			</span>
		);

	return (
		<div className="group relative flex min-h-16 items-center gap-1 border-border border-b py-1">
			<button
				type="button"
				data-book-id={book.id}
				draggable={draggable}
				data-book-title={book.title}
				data-selected={selectable && selected ? "true" : undefined}
				aria-label={bookTitle(book)}
				aria-describedby={detailsId}
				aria-pressed={selectable ? selected : undefined}
				className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-3 rounded-sm border-0 bg-transparent p-0 text-left text-foreground outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-70"
				{...handlers}
			>
				{/* Leading pip rather than the grid's scrim: a wash over a thumbnail this
			    small reads as a rendering fault. */}
				{selectable && (
					<span
						className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${
							selected
								? "border-primary bg-primary text-primary-foreground"
								: "border-border bg-background"
						}`}
					>
						{selected && <Check className="size-3.5" />}
					</span>
				)}
				<div className="relative h-15 w-10 shrink-0 overflow-hidden rounded-sm">
					<BookCover book={book} cover={cover} size="full" />
				</div>

				<div className="min-w-0 flex-1">
					<div className="truncate font-medium text-sm leading-5">
						{badge && !showsAuthor && <>{badge} </>}
						{bookTitle(book)}
					</div>
					<div id={detailsId}>
						<BookFieldLines
							surface="list"
							fields={fields}
							book={book}
							status={shownStatus}
							values={values}
							seriesBadge={badge}
						/>
						{inCollection && (
							<div className="truncate text-muted-foreground text-xs">{inCollection}</div>
						)}
						<div className="mt-1 flex flex-wrap items-center gap-2 empty:hidden">
							<DeviceBadge bookId={book.id} style="block" />
							<SyncExcludedBadge book={book} />
							<CopyAccessBadge book={book} />
						</div>
					</div>
				</div>
			</button>
			{!selectable && (
				<CardMoreButton title={bookTitle(book)} onMenu={onMenu} className="shrink-0" />
			)}
		</div>
	);
};

export default BookListItem;
