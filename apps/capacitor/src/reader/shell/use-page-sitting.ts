import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import { pageOfPosition } from "../pages/page-source";
import type { PositionController } from "../position/controller";
import { feedSession } from "./session-feed";

/** A page book's sitting: it counts the time spent on its pages, with no words or speed. */
export function usePageSitting(bookId: string, controller: PositionController | undefined) {
	const [browsing, setBrowsing] = useState(false);
	const sitting = useReadingSession({
		bookId,
		mode: "page",
		isReading: !!controller && !browsing,
		getPosition: () => controller?.word() ?? 0,
		countsWords: false,
	});
	const sittingRef = useRef(sitting);
	sittingRef.current = sitting;
	useEffect(() => {
		if (!controller) return;
		setBrowsing(controller.browseAnchor() !== null);
		return feedSession(
			controller,
			{
				markActivity: () => sittingRef.current.markActivity(),
				end: () => sittingRef.current.endSession(),
				discard: () => sittingRef.current.discardSession(),
				rewind: (word) => sittingRef.current.rewindSession(word),
				backfill: (span) => sittingRef.current.backfillSession(span),
				setReading: (reading) => setBrowsing(!reading),
			},
			(word, undo) =>
				toast.info(`Reading position moved to page ${pageOfPosition(word) + 1}`, {
					duration: 10_000,
					action: { label: "Undo", onClick: undo },
				}),
		);
	}, [controller]);
}
