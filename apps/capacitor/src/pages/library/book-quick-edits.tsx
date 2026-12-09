import {
	BOOK_STATUS_LABELS,
	type BookStatus,
	bookStatus,
	isBookStatus,
	nextRating,
	RATING_STARS,
	ratingStars,
	starFill,
} from "@lesefluss/core";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import { STAR_POSITIONS, StarGlyph } from "@lesefluss/ui/rating-stars";
import { Check, ChevronDown } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { queryHooks } from "../../services/db/hooks";
import type { Book } from "../../services/db/schema";
import { statusChoices } from "./book-actions/book-action-items";
import { useIsWideLayout } from "./book-edit-layout";

const FOCUS =
	"rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/** The shelf fact, tappable: picks a status without opening Edit. */
export const StatusFact: React.FC<{ book: Book }> = ({ book }) => {
	const [open, setOpen] = useState(false);
	const isWide = useIsWideLayout();
	const update = queryHooks.useUpdateBook();
	const setFinished = queryHooks.useSetBookFinished();
	const stored = isBookStatus(book.status) ? book.status : null;
	const choices = statusChoices(stored, bookStatus({ ...book, status: null }));

	// Finished is the stored finish, so it counts for goals, feed and stats too.
	const pick = (status: BookStatus | null) => {
		setOpen(false);
		// A stored Finished without a finish date still needs one, as the menu writes it.
		if (status === stored && status !== "finished") return;
		if (status === "finished") setFinished.mutate({ id: book.id, isFinished: true });
		else update.mutate({ id: book.id, values: { status } });
	};

	const list = (
		<div className="flex flex-col p-2 pb-4 md:pb-2" role="radiogroup" aria-label="Status">
			{choices.map((c) => (
				// biome-ignore lint/a11y/useSemanticElements: a styled choice row; a native radio input cannot hold the check layout
				<button
					key={c.label}
					type="button"
					role="radio"
					aria-checked={c.isCurrent}
					onClick={() => pick(c.status)}
					className="flex h-12 items-center gap-3 rounded-md px-3 text-left text-base text-foreground hover:bg-muted md:h-9 md:text-sm"
				>
					<span className="flex-1">{c.label}</span>
					{c.isCurrent && <Check className="size-4 text-primary" />}
				</button>
			))}
		</div>
	);
	const trigger = (
		<button
			type="button"
			data-testid="book-status-fact"
			aria-label={`Status: ${BOOK_STATUS_LABELS[bookStatus(book)]}. Change status`}
			onClick={isWide ? undefined : () => setOpen(true)}
			className={`${FOCUS} relative -my-1 inline-flex items-center gap-0.5 py-1 text-primary underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3 hover:underline`}
		>
			{BOOK_STATUS_LABELS[bookStatus(book)]}
			<ChevronDown className="size-3" />
		</button>
	);

	if (isWide) {
		return (
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>{trigger}</PopoverTrigger>
				<PopoverContent align="start" className="w-64 p-0">
					{list}
				</PopoverContent>
			</Popover>
		);
	}
	return (
		<>
			{trigger}
			<Drawer open={open} onOpenChange={setOpen}>
				<DrawerContent>
					<DrawerHeader>
						<DrawerTitle>Status</DrawerTitle>
					</DrawerHeader>
					{list}
				</DrawerContent>
			</Drawer>
		</>
	);
};

/** Empty stars only once a rating makes sense: a want-to-read book has nothing to rate. */
export function showsRatingFact(book: Book): boolean {
	if (book.rating !== null) return true;
	const status = bookStatus(book);
	return status === "finished" || status === "dropped";
}

/** Tappable stars in the hero; a second tap on a full star halves it. */
export const RatingFact: React.FC<{ book: Book }> = ({ book }) => {
	const update = queryHooks.useUpdateBook();
	// The row only refreshes once the write lands, so a quick second tap must read the first.
	const [rating, setRating] = useState(book.rating);
	useEffect(() => setRating(book.rating), [book.rating]);

	const rate = (star: number) => {
		const next = nextRating(rating, star);
		setRating(next);
		update.mutate(
			{ id: book.id, values: { rating: next } },
			{ onError: () => setRating(book.rating) },
		);
	};

	return (
		<fieldset
			className="m-0 -my-1 inline-flex min-w-0 items-center border-0 p-0"
			aria-label={
				rating === null ? "Not rated" : `Rated ${ratingStars(rating)} out of ${RATING_STARS}`
			}
			data-testid="book-rating-fact"
		>
			{STAR_POSITIONS.map((star) => {
				const target = nextRating(rating, star) / 2;
				return (
					<button
						key={star}
						type="button"
						aria-label={`Rate ${target} star${target === 1 ? "" : "s"}`}
						onClick={() => rate(star)}
						className={`${FOCUS} relative px-1.5 py-1 after:absolute after:inset-x-0 after:-inset-y-3 first:-ml-1.5`}
					>
						<StarGlyph fill={starFill(rating, star)} className="size-4" />
					</button>
				);
			})}
		</fieldset>
	);
};
