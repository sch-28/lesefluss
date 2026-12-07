import { useEffect } from "react";
import { liveToday, todayFigure } from "@/pages/library/reading-goal/goal-model";
import type { useReaderGoal } from "@/pages/reader/use-reader-goal";
import { formatReadingTime } from "@/utils/reading-time";
import type { PositionController } from "../position/controller";

type Goal = Pick<ReturnType<typeof useReaderGoal>, "goalPlan" | "furthestReadToday">;

/** What the goal chip and line show at `word`; the chip's bar in steps of a thousandth. */
function shownGoal(goal: Goal, word: number, wordCount: number): string {
	if (!goal.goalPlan) return "";
	const today = liveToday(goal.goalPlan, word, wordCount, goal.furthestReadToday);
	const left = formatReadingTime(today.minutesToGo);
	return `${today.isMet}:${todayFigure(today).done}:${left}:${Math.round(today.fraction * 1000)}`;
}

/**
 * Hands the goal the reading word only when what the goal shows changes, so
 * a move without a goal, or within one step of it, re-renders nothing.
 */
export function useGoalFollow(
	controller: PositionController | undefined,
	goal: Goal,
	wordCount: number,
	setWord: (word: number) => void,
): void {
	const { goalPlan, furthestReadToday } = goal;
	useEffect(() => {
		if (!controller) return;
		setWord(controller.word());
		if (!goalPlan) return;
		const of = (word: number) => shownGoal({ goalPlan, furthestReadToday }, word, wordCount);
		let shown = of(controller.word());
		return controller.subscribe((word) => {
			const next = of(word);
			if (next === shown) return;
			shown = next;
			setWord(word);
		});
	}, [controller, goalPlan, furthestReadToday, wordCount, setWord]);
}
