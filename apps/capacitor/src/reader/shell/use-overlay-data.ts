import { useEffect, useMemo, useRef, useState } from "react";
import { announce } from "@/pages/reader/reader-announcer";
import type { GlossaryRange } from "@/pages/reader/use-glossary-decorations";
import { useReaderGoal } from "@/pages/reader/use-reader-goal";
import type { Book } from "@/services/db/schema";
import { requestReminderSync } from "@/services/goal-reminders";
import type { Overlays } from "../overlays/overlays";
import type { PositionController } from "../position/controller";

const wordItself = (word: number) => word;

/**
 * Today's goal for the overlay layer's line and the progress label, and the
 * glossary badges. The goal follows the saved position (the browse anchor
 * while browsing), as in the classic reader.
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
	const goal = useReaderGoal(book, word, wordItself);
	const goalWord = goal.goalDivider?.paragraphIndex ?? null;
	const label = goal.goalDivider?.divider.label ?? "";
	const isMet = goal.goalDivider?.divider.passed ?? false;
	useEffect(() => {
		overlays?.setGoal(goalWord === null ? null : { word: goalWord, label, isMet });
	}, [overlays, goalWord, label, isMet]);
	// Unset until the goal plan loads, so a target already met at open is not announced.
	const wasMet = useRef<boolean | null>(null);
	const loaded = goal.goalDivider !== undefined;
	useEffect(() => {
		if (!loaded) return;
		if (isMet && wasMet.current === false) announce("Today's target met");
		wasMet.current = isMet;
	}, [loaded, isMet]);
	const isTodayMet = goal.goalToday?.isMet ?? false;
	// Each move while today is met, as the classic reader's saves do; the sync is debounced.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on each move
	useEffect(() => {
		if (isTodayMet) requestReminderSync();
	}, [isTodayMet, word]);

	const badges = useMemo(
		() =>
			[...glossaryRanges.values()]
				.flat()
				.filter((g) => !g.hideMarker)
				.map((g) => ({
					word: g.startWord,
					color: g.color,
					initial: (g.label.trim()[0] ?? "?").toUpperCase(),
				})),
		[glossaryRanges],
	);
	useEffect(() => {
		overlays?.setBadges(badges);
	}, [overlays, badges]);

	return { ...goal, word };
}
