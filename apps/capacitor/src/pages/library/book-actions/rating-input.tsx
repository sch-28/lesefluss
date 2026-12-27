import { nextRating, RATING_STARS, ratingStars, starFill } from "@lesefluss/core";
import { STAR_POSITIONS, StarGlyph } from "@lesefluss/ui/rating-stars";
import type React from "react";

/** Five stars a tap sets; a second tap on a full star halves it. */
export const RatingInput: React.FC<{
	rating: number | null;
	onRate: (rating: number) => void;
}> = ({ rating, onRate }) => (
	<fieldset
		// The empty slot before the stars is as wide as the number's after them, so the stars sit in the middle.
		className="m-0 flex min-w-0 items-center justify-center gap-1 border-0 p-0 before:-mr-1 before:w-11"
		aria-label={
			rating === null ? "Not rated" : `Rated ${ratingStars(rating)} out of ${RATING_STARS}`
		}
	>
		{STAR_POSITIONS.map((star) => {
			const next = nextRating(rating, star);
			const target = next / 2;
			return (
				<button
					key={star}
					type="button"
					aria-label={`Rate ${target} star${target === 1 ? "" : "s"}`}
					onClick={() => onRate(next)}
					className="p-1"
				>
					<StarGlyph fill={starFill(rating, star)} className="size-8" />
				</button>
			);
		})}
		<span aria-hidden className="ml-2 w-8 text-muted-foreground text-sm tabular-nums">
			{rating === null ? "" : ratingStars(rating)}
		</span>
	</fieldset>
);
