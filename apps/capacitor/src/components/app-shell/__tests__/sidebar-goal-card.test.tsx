import { wordPos } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../../services/db/schema";
import type { ReadingGoalPlanResult } from "../../../services/stats/reading-goal";
import { type Rendered, render } from "../../../test/render";

let continueReading: { book: Book; open: () => void } | null = null;
let plans: { plan: ReadingGoalPlanResult }[] = [];
let streakDays = 0;
let todayTotals: { minutes: number } | undefined;

vi.mock("../../../hooks/use-continue-reading", () => ({
	useContinueReading: () => continueReading,
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useActiveGoalPlans: () => ({ data: plans }),
		useStatsStreak: () => ({ data: { current: streakDays } }),
		useStatsSpeedModel: () => ({ data: undefined }),
		useStatsPeriodTotals: () => ({ data: todayTotals }),
	},
}));
vi.mock("../../../pages/library/reading-goal/goal-setup-sheet", () => ({
	GoalSetupSheet: () => null,
}));

const { SidebarGoalCard } = await import("../sidebar-goal-card");

function book(overrides: Partial<Book> = {}): Book {
	return {
		id: "b1",
		title: "Dune",
		seriesId: null,
		wordCount: 1000,
		wordPosition: 100,
		deleted: false,
		...overrides,
	} as Book;
}

const activePlan = {
	plan: {
		kind: "plan",
		isComplete: false,
		isTodayMet: false,
		dailyMinutes: 30,
		dailyTarget: { minutes: 30 },
		progressToday: { minutes: 19 },
	},
} as unknown as { plan: ReadingGoalPlanResult };

let rendered: Rendered;

beforeEach(() => {
	continueReading = null;
	plans = [];
	streakDays = 12;
	todayTotals = { minutes: 2 };
});

afterEach(() => rendered.unmount());

const label = () => rendered.container.querySelector("[title]")?.getAttribute("title");

describe("SidebarGoalCard", () => {
	it("names the streak on the ring when no book was read yet", async () => {
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("Today 2 min, 12-day streak");
		expect(rendered.container.querySelector(".sr-only")?.textContent).toBe(
			"Today 2 min, 12-day streak",
		);
		expect(rendered.container.querySelector("button")).toBeNull();
	});

	it("names the streak and continues the book when it can't take a goal", async () => {
		const open = vi.fn();
		continueReading = { book: book({ wordPosition: wordPos(1000), finishedAt: 1 }), open };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		const ring = rendered.getButton("Continue Dune: today 2 min, 12-day streak");
		expect(ring.title).toBe("Continue Dune: today 2 min, 12-day streak");
		ring.click();
		expect(open).toHaveBeenCalledOnce();
	});

	it("offers a goal for a book that can take one", async () => {
		continueReading = { book: book(), open: vi.fn() };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(rendered.getButton("Set a reading goal for Dune").textContent).toBe("");
	});

	it("names the goal minutes and streak and continues the book when both exist", async () => {
		const open = vi.fn();
		plans = [activePlan];
		continueReading = { book: book(), open };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		const ring = rendered.getButton("Continue Dune: today 2 min, goal 19 of 30 min, 12-day streak");
		expect(ring.textContent).toBe("");
		ring.click();
		expect(open).toHaveBeenCalledOnce();
	});

	it("is the same ring button when collapsed", async () => {
		plans = [activePlan];
		continueReading = { book: book(), open: vi.fn() };
		rendered = await render(<SidebarGoalCard isCollapsed />);
		expect(
			rendered.getButton("Continue Dune: today 2 min, goal 19 of 30 min, 12-day streak")
				.textContent,
		).toBe("");
	});

	it("names today's goal minutes even with no book to continue", async () => {
		plans = [activePlan];
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("Today 2 min, goal 19 of 30 min, 12-day streak");
		expect(rendered.container.querySelector("button")).toBeNull();
	});

	it("names the streak when collapsed", async () => {
		streakDays = 0;
		rendered = await render(<SidebarGoalCard isCollapsed />);
		expect(rendered.container.querySelector(".sr-only")?.textContent).toBe(
			"Today 2 min, no streak yet",
		);
		expect(rendered.container.querySelector("button")).toBeNull();
	});

	it("leaves today's minutes out until they load", async () => {
		todayTotals = undefined;
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("12-day streak");
	});

	it("names today's minutes over every book, not only a goal's book", async () => {
		plans = [{ plan: { ...activePlan.plan, progressToday: { minutes: 0 } } }] as typeof plans;
		todayTotals = { minutes: 52 };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("Today 52 min, goal 0 of 30 min, 12-day streak");
	});

	it("names today's minutes and the goal in Stats' hours past an hour", async () => {
		plans = [
			{
				plan: {
					...activePlan.plan,
					dailyMinutes: 90,
					dailyTarget: { minutes: 90 },
					progressToday: { minutes: 75 },
				},
			},
		] as typeof plans;
		todayTotals = { minutes: 75 };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("Today 1h 15m, goal 1h\u00a015m of 1h\u00a030m, 12-day streak");
	});

	it("names the goal's full minutes past the goal", async () => {
		plans = [
			{ plan: { ...activePlan.plan, isTodayMet: true, progressToday: { minutes: 40 } } },
		] as typeof plans;
		todayTotals = { minutes: 40 };
		rendered = await render(<SidebarGoalCard isCollapsed={false} />);
		expect(label()).toBe("Today 40 min, goal 40 of 30 min, 12-day streak");
	});
});
