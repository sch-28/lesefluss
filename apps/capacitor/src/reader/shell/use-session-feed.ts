import { type RefObject, useEffect } from "react";
import { toast } from "@/components/toast";
import type { useReadingSession } from "@/pages/reader/use-reading-session";
import { formatPercent } from "@/utils/format-percent";
import type { ReaderSession } from "./reader-session";
import { feedSession } from "./session-feed";

type Sitting = ReturnType<typeof useReadingSession>;

/** The sitting fed from the session's controller; `setBrowsing` follows browse. */
export function useSessionFeed(
	session: ReaderSession | null,
	sittingRef: RefObject<Sitting | null>,
	setBrowsing: (browsing: boolean) => void,
) {
	useEffect(() => {
		if (!session) return;
		const { controller, renderer } = session;
		const wordCount = renderer.model.wordChars.length;
		setBrowsing(controller.browseAnchor() !== null);
		return feedSession(
			controller,
			{
				markActivity: () => sittingRef.current?.markActivity(),
				end: () => sittingRef.current?.endSession(),
				discard: () => sittingRef.current?.discardSession(),
				rewind: (word) => sittingRef.current?.rewindSession(word),
				backfill: (span) => sittingRef.current?.backfillSession(span),
				setReading: (reading) => setBrowsing(!reading),
			},
			(word, undo) =>
				toast.info(`Reading position moved to ${formatPercent((word / wordCount) * 100)}`, {
					duration: 10_000,
					action: { label: "Undo", onClick: undo },
				}),
		);
	}, [session, sittingRef, setBrowsing]);
}
