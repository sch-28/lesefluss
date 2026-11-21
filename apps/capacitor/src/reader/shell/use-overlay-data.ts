import { useEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/pages/reader/reader-announcer";
import type { GlossaryRange } from "@/pages/reader/use-glossary-decorations";
import { useReaderGoal } from "@/pages/reader/use-reader-goal";
import type { Book } from "@/services/db/schema";
import type { Overlays } from "../overlays/overlays";
import type { PositionController } from "../position/controller";

const wordItself = (word: number) => word;

/**
 * Today's goal line and the glossary badges for the overlay layer. The goal
 * follows the saved position (the browse anchor while browsing), as in the
 * classic reader; `reportFurthestRead` goes to the reading session.
 */
export function useOverlayData(
	overlays: Overlays | null,
	book: Book,
	controller: PositionController | undefined,
	glossaryRanges: Map<number, GlossaryRange[]>,
) {
	const [word, setWord] = useState<number>(book.wordPosition);
	useEffect(() => {
		if (!controller) return;
		setWord(controller.word());
		return controller.subscribe(setWord);
	}, [controller]);
	// The paragraph lookup is the word itself: the line is placed by its word's block.
	const { goalDivider, reportFurthestRead } = useReaderGoal(book, word, wordItself);
	const goalWord = goalDivider?.paragraphIndex ?? null;
	const label = goalDivider?.divider.label ?? "";
	const isMet = goalDivider?.divider.passed ?? false;

	useEffect(() => {
		overlays?.setGoal(goalWord === null ? null : { word: goalWord, label, isMet });
	}, [overlays, goalWord, label, isMet]);

	// Unset until the goal plan loads, so a target already met at open is not announced.
	const wasMet = useRef<boolean | null>(null);
	const loaded = goalDivider !== undefined;
	useEffect(() => {
		if (!loaded) return;
		if (isMet && wasMet.current === false) announce("Today's target met");
		wasMet.current = isMet;
	}, [loaded, isMet]);

	const badges = useMemo(
		() =>
			[...glossaryRanges.values()].flat().flatMap((g) =>
				g.hideMarker
					? []
					: [
							{
								word: g.startWord,
								color: g.color,
								initial: (g.label.trim()[0] ?? "?").toUpperCase(),
							},
						],
			),
		[glossaryRanges],
	);
	useEffect(() => {
		overlays?.setBadges(badges);
	}, [overlays, badges]);

	return reportFurthestRead;
}
