import type React from "react";
import { RatingInput } from "@/pages/library/book-actions/rating-input";
import type { BookEndEdits } from "./book-end-edits";
import { EndNote } from "./book-end-note";

export const EndRating: React.FC<{ edits: BookEndEdits }> = ({ edits }) => (
	<div className="flex flex-col items-center gap-1" data-testid="book-end-rating">
		<p aria-hidden className="m-0 text-muted-foreground text-sm">
			{edits.rating === null ? "How was it?" : "Your rating"}
		</p>
		<RatingInput rating={edits.rating} onRate={edits.rate} />
		<EndNote edits={edits} />
	</div>
);
