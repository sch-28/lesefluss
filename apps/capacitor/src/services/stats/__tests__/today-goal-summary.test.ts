import { describe, expect, it } from "vitest";
import type { ReadingGoalPlan, ReadingGoalPlanResult } from "../reading-goal";
import { formatGoalProgress, summarizeTodayGoals } from "../today-goal-summary";

function plan(fields: {
	dailyMinutes?: number | null;
	targetMinutes?: number;
	readMinutes?: number;
	isTodayMet?: boolean;
	isComplete?: boolean;
}): { plan: ReadingGoalPlanResult } {
	const p = {
		kind: "plan",
		dailyMinutes: fields.dailyMinutes ?? null,
		dailyTarget: { words: 0, percent: 0, minutes: fields.targetMinutes ?? 0 },
		progressToday: { words: 0, percent: 0, minutes: fields.readMinutes ?? 0 },
		isTodayMet: fields.isTodayMet ?? false,
		isComplete: fields.isComplete ?? false,
	} as Partial<ReadingGoalPlan> as ReadingGoalPlan;
	return { plan: p };
}

describe("summarizeTodayGoals", () => {
	it("is none without a goal that needs reading today", () => {
		expect(summarizeTodayGoals([])).toEqual({ kind: "none" });
		expect(
			summarizeTodayGoals([
				plan({ dailyMinutes: 20, isComplete: true }),
				{ plan: { kind: "unknown-length", daysRead: 2, isComplete: false } },
			]),
		).toEqual({ kind: "none" });
	});

	it("sums minute goals and word goals at their minutes", () => {
		const summary = summarizeTodayGoals([
			plan({ dailyMinutes: 20, readMinutes: 12 }),
			plan({ targetMinutes: 10, readMinutes: 7.5 }),
		]);
		expect(summary).toEqual({
			kind: "goals",
			minutesRead: 19.5,
			minutesNeeded: 30,
			fraction: 0.65,
			isMet: false,
		});
		if (summary.kind === "goals") expect(formatGoalProgress(summary)).toBe("19 of 30 min");
	});

	it("rounds the minutes needed the way a goal row names its daily minutes", () => {
		const summary = summarizeTodayGoals([plan({ targetMinutes: 25.4, readMinutes: 1 })]);
		if (summary.kind === "goals") expect(formatGoalProgress(summary)).toBe("1 of 25 min");
		expect(summary.kind).toBe("goals");
	});

	it("caps each goal at its own need, and a met goal counts in full", () => {
		const summary = summarizeTodayGoals([
			plan({ dailyMinutes: 20, readMinutes: 45, isTodayMet: true }),
			plan({ dailyMinutes: 10, readMinutes: 0 }),
		]);
		expect(summary).toMatchObject({ minutesRead: 20, minutesNeeded: 30, isMet: false });
	});

	it("is met once every goal is met", () => {
		const summary = summarizeTodayGoals([
			plan({ dailyMinutes: 20, readMinutes: 20, isTodayMet: true }),
			plan({ targetMinutes: 8.2, readMinutes: 3, isTodayMet: true }),
		]);
		expect(summary).toMatchObject({ fraction: 1, isMet: true });
		if (summary.kind === "goals") expect(formatGoalProgress(summary)).toBe("28 of 28 min");
	});
});

describe("formatGoalProgress", () => {
	it("keeps minutes under an hour and uses Stats' hours past one", () => {
		expect(formatGoalProgress({ minutesRead: 59, minutesNeeded: 59, isMet: false })).toBe(
			"59 of 59 min",
		);
		expect(formatGoalProgress({ minutesRead: 45, minutesNeeded: 90, isMet: false })).toBe(
			"45\u00a0min of 1h\u00a030m",
		);
		expect(formatGoalProgress({ minutesRead: 75, minutesNeeded: 90, isMet: false })).toBe(
			"1h\u00a015m of 1h\u00a030m",
		);
		expect(formatGoalProgress({ minutesRead: 0, minutesNeeded: 120, isMet: true })).toBe(
			"2h of 2h",
		);
	});
});
