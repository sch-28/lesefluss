import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { requestSyncPush } from "@/pages/reader/position-write";
import { bookKeys, serialKeys, statsKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import type { SaveSource } from "@/test-hooks/reader";
import type { PositionController } from "../position/types";
import type { PagePositions } from "./layout-views/page-positions";
import type { LayoutView } from "./use-layout-view";

export type BookFinish = {
	isFinished: boolean;
	/** Mark as finished / Mark as not finished: the user's word, which reading never overrides on this visit. */
	set(isFinished: boolean): void;
	/** The end was read: finishes the book once, unless it is finished or the user set it on this visit. */
	byReading(): void;
};

/** The user reading on: never a browse, a jump, a scrub or a restored place. */
const READING_SOURCES: ReadonlySet<SaveSource> = new Set(["settle", "rsvp", "read-aloud"]);

/**
 * Whether a move read the book's end. `isAtEnd` is what the move shows: for a
 * settle the last words on screen or the last page, for RSVP and the voice their word.
 */
export function readsEnd(source: SaveSource, isBrowsing: boolean, isAtEnd: boolean): boolean {
	return isAtEnd && !isBrowsing && READING_SOURCES.has(source);
}

export function useBookFinish(bookId: string, finishedAt: number | null): BookFinish {
	const qc = useQueryClient();
	const [isFinished, setFinished] = useState(finishedAt != null);
	const live = useRef({ isFinished, isUserSet: false });
	const actions = useMemo(() => {
		const write = (on: boolean) => {
			live.current.isFinished = on;
			setFinished(on);
			const saved = on ? queries.markBookFinished(bookId) : queries.markBookNotFinished(bookId);
			saved.then(
				() => refreshFinished(qc, bookId),
				() => {
					live.current.isFinished = !on;
					setFinished(!on);
					toast.error("Couldn't save your changes");
				},
			);
		};
		return {
			set: (on: boolean) => {
				live.current.isUserSet = true;
				write(on);
			},
			byReading: () => {
				if (!live.current.isUserSet && !live.current.isFinished) write(true);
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

/** A text book: a settle with its last words on screen, or RSVP or the voice on its last word. */
export function useFinishOnReadEnd(
	finish: BookFinish,
	controller: PositionController | undefined,
	view: LayoutView | null,
	wordCount: number,
) {
	const { byReading } = finish;
	useEffect(() => {
		if (!controller || !view || wordCount === 0) return;
		return controller.subscribe((word, source) => {
			const shownLast = source === "settle" ? (view.api.visibleWords()?.last ?? -1) : word;
			if (readsEnd(source, controller.browseAnchor() !== null, shownLast >= wordCount - 1))
				byReading();
		});
	}, [controller, view, wordCount, byReading]);
}

/** A page book: a settle on its last page; a one-page book's only page is its last from the start. */
export function useFinishOnLastPage(
	finish: BookFinish,
	controller: PositionController | undefined,
	positions: PagePositions | null,
) {
	const { byReading } = finish;
	useEffect(() => {
		if (!controller || !positions || positions.pageCount === 0) return;
		const last = positions.pageCount - 1;
		if (last === 0 && controller.browseAnchor() === null) byReading();
		return controller.subscribe((word, source) => {
			if (readsEnd(source, controller.browseAnchor() !== null, positions.pageOf(word) >= last))
				byReading();
		});
	}, [controller, positions, byReading]);
}
