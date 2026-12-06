import { formatMinutesOf } from "../../utils/date-utils";
import type { ReadingGoalPlan, ReadingGoalPlanResult } from "./reading-goal";

export type TodayGoalSummary =
	| { kind: "none" }
	| { kind: "goals"; minutesRead: number; minutesNeeded: number; fraction: number; isMet: boolean };

/**
 * Today's minutes against what every active goal needs today. Until every goal is
 * met, each counts at most its own need, so a long sitting in one book never reads
 * as another's goal done; once all are met, every minute read counts. A met goal
 * counts at least its need, since a word goal's minutes are only an estimate at
 * the reader's pace.
 */
export function summarizeTodayGoals(
	plans: readonly { plan: ReadingGoalPlanResult }[],
): TodayGoalSummary {
	let minutesRead = 0;
	let minutesFilled = 0;
	let minutesNeeded = 0;
	let isMet = true;
	for (const { plan } of plans) {
		if (plan.kind !== "plan" || plan.isComplete) continue;
		const need = plan.dailyMinutes ?? plan.dailyTarget.minutes;
		if (need <= 0) continue;
		minutesNeeded += need;
		const read = plan.isTodayMet
			? Math.max(need, plan.progressToday.minutes)
			: plan.progressToday.minutes;
		minutesRead += read;
		minutesFilled += Math.min(need, read);
		isMet &&= plan.isTodayMet;
	}
	if (minutesNeeded === 0) return { kind: "none" };
	return {
		kind: "goals",
		minutesRead: isMet ? minutesRead : minutesFilled,
		minutesNeeded,
		fraction: Math.min(1, minutesFilled / minutesNeeded),
		isMet,
	};
}

type GoalProgress = { minutesRead: number; minutesNeeded: number; isMet: boolean };

/** Read rounds down and is never capped at the need; a met day reads at least its need. */
export function goalProgressMinutes(progress: GoalProgress): { read: number; needed: number } {
	// Rounded like the goal rows' "25 min a day", so one goal never reads as two targets.
	const needed = Math.max(1, Math.round(progress.minutesNeeded));
	const floored = Math.floor(progress.minutesRead);
	const read = progress.isMet ? Math.max(needed, floored) : floored;
	return { read, needed };
}

/** "19 of 30 min", "40 of 30 min" past the goal, "45 min of 1h 30m" past an hour: the one way every screen shows a goal's progress today. */
export function formatGoalProgress(progress: GoalProgress): string {
	const { read, needed } = goalProgressMinutes(progress);
	return formatMinutesOf(read, needed, " of ");
}

/** The goals that can still be edited: a known length and not yet finished. */
export function editableGoals<G>(
	plans: readonly { goal: G; plan: ReadingGoalPlanResult }[],
): { goal: G; plan: ReadingGoalPlan }[] {
	return plans.flatMap(({ goal, plan }) =>
		plan.kind === "plan" && !plan.isComplete ? [{ goal, plan }] : [],
	);
}
