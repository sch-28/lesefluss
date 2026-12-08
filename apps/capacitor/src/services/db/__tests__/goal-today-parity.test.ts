// @vitest-environment node
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startOfLocalDay } from "../../../utils/date-utils";
import { formatGoalProgress, summarizeTodayGoals } from "../../stats/today-goal-summary";
import { todayMinutes } from "../../stats/today-minutes";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { createGoal, getActiveGoalPlans } = await import("../queries/reading-goals");
const { getPeriodTotals } = await import("../queries/stats");

const MIN = 60_000;
const NOW = new Date(2026, 2, 10, 20).getTime();
const DAY_START = startOfLocalDay(NOW);

function insertBook(id: string) {
	raw
		.prepare(
			"INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES (?,?,'epub',1,0,200000,0,0,0)",
		)
		.run(id, id);
}

let sessionSeq = 0;
function insertSitting(bookId: string, startedAt: number, durationMs: number) {
	sessionSeq += 1;
	raw
		.prepare(
			`INSERT INTO reading_sessions
			 (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, wpm_avg, updated_at)
			 VALUES (?,?,'scroll',?,?,?,100,0,100,NULL,?)`,
		)
		.run(`s${sessionSeq}`, bookId, startedAt, startedAt + durationMs, durationMs, startedAt);
}

async function goalAndToday() {
	const summary = summarizeTodayGoals(await getActiveGoalPlans(NOW));
	if (summary.kind !== "goals") throw new Error("expected goals");
	const totals = await getPeriodTotals(DAY_START, DAY_START + 24 * 60 * MIN);
	return { summary, today: todayMinutes(totals.minutes) };
}

beforeEach(async () => {
	raw.exec("DELETE FROM reading_goals; DELETE FROM books; DELETE FROM reading_sessions;");
	insertBook("goal");
	await createGoal(
		{
			id: "goal",
			seriesId: null,
			deleted: false,
			wordPosition: wordPos(0),
			wordCount: 200_000,
			finishedAt: null,
		},
		{ mode: "pace", dailyPercent: 1, dailyMinutes: 30 },
		DAY_START - 24 * 60 * MIN,
	);
});

describe("today's goal minutes and today's total", () => {
	it("count every sitting's rounded minutes alike and drop a short sitting from both", async () => {
		insertSitting("goal", DAY_START + 8 * 60 * MIN, 5.5 * MIN);
		insertSitting("goal", DAY_START + 9 * 60 * MIN, 4.6 * MIN);
		insertSitting("goal", DAY_START + 10 * 60 * MIN, 40_000);

		const { summary, today } = await goalAndToday();
		expect(today).toBe(11);
		expect(summary.minutesRead).toBe(today);
		expect(formatGoalProgress(summary)).toBe("11 of 30 min");
	});

	it("meet a minute goal only once today's total reaches it", async () => {
		for (let i = 0; i < 6; i++) insertSitting("goal", DAY_START + (8 + i) * 60 * MIN, 4.6 * MIN);

		const { summary, today } = await goalAndToday();
		expect(today).toBe(30);
		expect(summary.isMet).toBe(true);
		expect(summary.minutesRead).toBe(30);
	});

	it("leave a goal unmet while today's total is under it, though the raw time is over", async () => {
		for (let i = 0; i < 4; i++) insertSitting("goal", DAY_START + (8 + i) * 60 * MIN, 7.4 * MIN);

		const { summary, today } = await goalAndToday();
		expect(today).toBe(28);
		expect(summary.isMet).toBe(false);
		expect(formatGoalProgress(summary)).toBe("28 of 30 min");
	});
});
