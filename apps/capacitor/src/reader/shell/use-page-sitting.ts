import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { useReadingSession } from "@/pages/reader/use-reading-session";
import { pageOfPosition } from "../pages/page-source";
import type { PositionController } from "../position/controller";
import { feedSession } from "./session-feed";

/** A sitting in pages (a page book, a text PDF read as Pages): time on its pages, no words or speed. */
export function usePageSitting(
	bookId: string,
	controller: PositionController | undefined,
	pageOf = pageOfPosition,
	isPaused = false,
) {
	const [browsing, setBrowsing] = useState(false);
	const sitting = useReadingSession({
		bookId,
		mode: "page",
		isReading: !!controller && !browsing && !isPaused,
		getPosition: () => controller?.word() ?? 0,
		countsWords: false,
	});
	const live = useRef({ sitting, pageOf });
	live.current = { sitting, pageOf };
	useEffect(() => {
		if (!controller) return;
		setBrowsing(controller.browseAnchor() !== null);
		return feedSession(
			controller,
			{
				markActivity: () => live.current.sitting.markActivity(),
				end: () => live.current.sitting.endSession(),
				discard: () => live.current.sitting.discardSession(),
				rewind: (word) => live.current.sitting.rewindSession(word),
				backfill: (span) => live.current.sitting.backfillSession(span),
				setReading: (reading) => setBrowsing(!reading),
			},
			(word, undo) =>
				toast.info(`Reading position moved to page ${live.current.pageOf(word) + 1}`, {
					duration: 10_000,
					action: { label: "Undo", onClick: undo },
				}),
		);
	}, [controller]);
}
