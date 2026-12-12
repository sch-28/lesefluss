import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { requestSyncPush } from "@/pages/reader/position-write";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { Book } from "@/services/db/schema";
import type { BookFinish } from "./book-finish";

export type BookEndEdits = {
	rating: number | null;
	review: string | null;
	/** Saves the rating; a book not yet finished is finished once it lands. */
	rate(next: number): void;
	/** Rejects, after a toast, so the dialog keeps the draft. */
	saveReview(next: string | null): Promise<void>;
};

/**
 * The end card's rating and note. The open reader's book query never refetches, so this
 * visit's edits are held here, beside the finish, where they outlive the card's remounts.
 */
export function useBookEndEdits(book: Book, finish: BookFinish): BookEndEdits {
	const qc = useQueryClient();
	const [rating, setRating] = useState(book.rating);
	const [review, setReview] = useState(book.review);
	useEffect(() => setRating(book.rating), [book.rating]);
	useEffect(() => setReview(book.review), [book.review]);
	const live = useRef({ rating, taps: 0, finish });
	live.current.rating = rating;
	live.current.finish = finish;

	const actions = useMemo(() => {
		const save = async (values: Partial<Pick<Book, "rating" | "review">>) => {
			await queries.updateBook(book.id, values);
			void qc.invalidateQueries({ queryKey: bookKeys.all, exact: true });
			void qc.invalidateQueries({ queryKey: bookKeys.allIncludingChapters, exact: true });
			// A refetch under the open reader would re-seed it.
			void qc.invalidateQueries({
				queryKey: bookKeys.detail(book.id),
				exact: true,
				refetchType: "none",
			});
			requestSyncPush();
		};
		return {
			rate(next: number) {
				const before = live.current.rating;
				const tap = ++live.current.taps;
				live.current.rating = next;
				setRating(next);
				save({ rating: next }).then(
					() => {
						if (!live.current.finish.isFinished) live.current.finish.set(true);
					},
					() => {
						if (tap === live.current.taps) setRating(before);
						toast.error("Couldn't save your changes");
					},
				);
			},
			async saveReview(next: string | null) {
				try {
					await save({ review: next });
				} catch (error) {
					toast.error("Couldn't save your changes");
					throw error;
				}
				setReview(next);
			},
		};
	}, [book.id, qc]);
	return { rating, review, ...actions };
}
