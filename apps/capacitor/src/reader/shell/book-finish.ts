import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { requestSyncPush } from "@/pages/reader/position-write";
import { bookKeys, serialKeys, statsKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { PositionController } from "../position/types";

export type BookFinish = {
	isFinished: boolean;
	/**
	 * Mark as finished / Mark as not finished: the user's word, which reading never overrides on this
	 * visit. Mark as finished while browsing saves the browsed end as the place, as Read here would.
	 */
	set(isFinished: boolean): void;
	/** The end was read: finishes the book once, unless it is finished or the user set it on this visit. */
	byReading(): void;
};

export function useBookFinish(
	bookId: string,
	finishedAt: number | null,
	controller?: Pick<PositionController, "browseAnchor" | "readFromHere">,
): BookFinish {
	const qc = useQueryClient();
	const controllerRef = useRef(controller);
	controllerRef.current = controller;
	const [isFinished, setFinished] = useState(finishedAt != null);
	const live = useRef({ isFinished, isUserSet: false, writes: 0, hasReadEnd: false });
	const seen = useRef(finishedAt);
	// A finish or its undo pulled by sync; a pull landing under this visit's own write still carries the old state.
	useEffect(() => {
		if (seen.current === finishedAt) return;
		seen.current = finishedAt;
		if (live.current.writes > 0) return;
		live.current.isFinished = finishedAt != null;
		setFinished(finishedAt != null);
	}, [finishedAt]);
	const actions = useMemo(() => {
		const write = (on: boolean) => {
			live.current.isFinished = on;
			live.current.writes++;
			setFinished(on);
			const saved = on ? queries.markBookFinished(bookId) : queries.markBookNotFinished(bookId);
			saved
				.then(
					() => refreshFinished(qc, bookId),
					() => {
						live.current.isFinished = !on;
						setFinished(!on);
						toast.error("Couldn't save your changes");
					},
				)
				.finally(() => live.current.writes--);
		};
		return {
			set: (on: boolean) => {
				live.current.isUserSet = true;
				const browsing = controllerRef.current;
				if (on && browsing?.browseAnchor()) browsing.readFromHere();
				write(on);
			},
			byReading: () => {
				if (live.current.isUserSet) return;
				if (!live.current.isFinished) {
					live.current.hasReadEnd = true;
					return write(true);
				}
				if (live.current.hasReadEnd) return;
				live.current.hasReadEnd = true;
				// A reread of a finished book may carry a stored Reading, which only a finish lifts.
				queries.markBookFinished(bookId).then(
					() => refreshFinished(qc, bookId),
					() => {},
				);
			},
		};
	}, [bookId, qc]);
	return { isFinished, ...actions };
}

// The open reader's own book query only goes stale: a refetch under it would re-seed the reader.
function refreshFinished(qc: QueryClient, bookId: string) {
	void qc.invalidateQueries({ queryKey: bookKeys.all, exact: true });
	void qc.invalidateQueries({ queryKey: bookKeys.allIncludingChapters, exact: true });
	void qc.invalidateQueries({
		queryKey: bookKeys.detail(bookId),
		exact: true,
		refetchType: "none",
	});
	void qc.invalidateQueries({ queryKey: serialKeys.all });
	void qc.invalidateQueries({ queryKey: statsKeys.all });
	requestSyncPush();
}
