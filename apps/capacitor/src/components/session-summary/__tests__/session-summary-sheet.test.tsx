import { computeSpeedModel, type Milestones, type SpeedModel, wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRow } from "../../../services/reading-sessions/rules";
import {
	CLOSE_SETTLE_MS,
	closeVisit,
	holdSummaryUntil,
	openVisit,
	recordSitting,
	resetSummaryStore,
} from "../../../services/reading-sessions/summary-store";
import type { ShareCardData } from "../../../services/share-card/render";
import type { ReadingGoalPlan } from "../../../services/stats/reading-goal";
import { click, type Rendered, render } from "../../../test/render";

const saveSettings = vi.fn();
const modelWithout = vi.fn();
let model: SpeedModel | undefined;
let milestones: Milestones = { reached: [], next: [] };
const sharedCards: Extract<ShareCardData, { kind: "book" }>[] = [];
let goalPlan: { plan: Partial<ReadingGoalPlan> } | null = null;
let periodMinutes = 52;
let isTrendPending = false;
let isMilestonesFetching = false;
let isBookFetching = false;
let libraryBooks: { id: string; wordPosition: number }[] = [];
const WORD_BOOK = { id: "b1", title: "Morning Star", wordCount: 100_000, wordPosition: 41_000 };
let bookData: Record<string, unknown> = WORD_BOOK;
const MIN = 60_000;
const settings = { showSessionSummary: true, speedWindow: "recent" };

vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useBook: () => ({
			data: bookData,
			isFetching: isBookFetching,
		}),
		useStatsSpeedModelWithout: (ids: string[]) => {
			modelWithout(ids);
			return { data: model };
		},
		useSettings: () => ({ data: settings }),
		useSaveSettings: () => ({ mutate: saveSettings }),
		useStatsPeriodTotals: () => ({ data: { minutes: periodMinutes, words: 0, booksFinished: 0 } }),
		useActiveGoalPlans: () => ({ data: [] }),
		useStatsStreak: () => ({ data: { current: 0 } }),
		useReadingGoalPlan: () => ({ data: goalPlan }),
		useStatsWpmTrend: () => ({ data: undefined, isPending: isTrendPending }),
		useStatsMilestones: () => ({ data: milestones, isFetching: isMilestonesFetching }),
		useBooks: () => ({
			data: { books: libraryBooks, covers: new Map([["b1", "data:image/png;base64,AA"]]) },
		}),
	},
}));
vi.mock("../../share-card/share-card-sheet", () => ({
	ShareCardSheet: ({ card }: { card: Extract<ShareCardData, { kind: "book" }> }) => {
		sharedCards.push(card);
		return <div data-testid="share-card-sheet" />;
	},
}));
const drawerProps: Record<string, unknown>[] = [];
vi.mock("@lesefluss/ui/drawer", async () => {
	const { drawerModule } = await import("../../../test/overlay-mocks");
	return {
		...drawerModule,
		Drawer: (p: Parameters<typeof drawerModule.Drawer>[0]) => {
			drawerProps.push(p);
			return drawerModule.Drawer(p);
		},
		DrawerFooter: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
	};
});
const navigate = vi.fn();
let pathname = "/tabs/library";
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
		select({ location: { pathname } }),
}));
vi.mock("@lesefluss/ui/dropdown-menu", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
	return {
		DropdownMenu: Pass,
		DropdownMenuTrigger: Pass,
		DropdownMenuContent: Pass,
		DropdownMenuItem: ({
			children,
			onSelect,
		}: {
			children?: React.ReactNode;
			onSelect: () => void;
		}) => (
			<button type="button" onClick={onSelect}>
				{children}
			</button>
		),
	};
});
vi.mock("../../book-cover", () => ({ default: () => null }));
vi.mock("../../../hooks/use-continue-reading", () => ({ useContinueReading: () => null }));
vi.mock("../../../pages/library/reading-goal/goal-sheet-for", () => ({ GoalSheetFor: () => null }));

const { SessionSummarySheet } = await import("../session-summary-sheet");
const { SidebarGoalCard } = await import("../../app-shell/sidebar-goal-card");

function sitting(durationMs: number, mode: SessionRow["mode"] = "scroll", wpm = 250): SessionRow {
	return {
		id: "s1",
		bookId: "b1",
		mode,
		startedAt: Date.now() - durationMs,
		endedAt: Date.now(),
		durationMs,
		wordsRead: Math.round((durationMs / MIN) * wpm),
		startWord: wordPos(41_000),
		endWord: wordPos(41_000 + Math.round((durationMs / MIN) * wpm)),
		furthestWord: null,
		fontSize: null,
		segmentWpm: null,
		wpmAvg: wpm,
		updatedAt: Date.now(),
	};
}

async function readAndClose(durationMs: number, row = sitting(durationMs)) {
	openVisit();
	recordSitting(row);
	closeVisit();
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, CLOSE_SETTLE_MS + 20));
	});
}

const sheet = () => document.querySelector("[data-testid=sheet]");

let view: Rendered | undefined;
beforeEach(() => {
	resetSummaryStore();
	drawerProps.length = 0;
	saveSettings.mockClear();
	modelWithout.mockClear();
	model = undefined;
	milestones = { reached: [], next: [] };
	sharedCards.length = 0;
	settings.showSessionSummary = true;
	goalPlan = null;
	periodMinutes = 52;
	isTrendPending = false;
	isMilestonesFetching = false;
	isBookFetching = false;
	libraryBooks = [];
	bookData = WORD_BOOK;
	navigate.mockClear();
	pathname = "/tabs/library";
});

function plan(over: Partial<ReadingGoalPlan>): { plan: Partial<ReadingGoalPlan> } {
	return {
		plan: {
			kind: "plan",
			isComplete: false,
			dailyMinutes: null,
			isTodayMet: false,
			projectedFinishDate: "2026-12-12",
			aheadBehind: { words: 0, percent: 0, days: 0 },
			progressToday: { words: 0, percent: 0, minutes: 0 },
			dailyTarget: { words: 0, percent: 0, minutes: 0 },
			...over,
		},
	};
}
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("SessionSummarySheet", () => {
	it("opens with the sitting's stats after a minute or more", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(34 * MIN);
		expect(sheet()?.textContent).toContain("Morning Star");
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toContain("34 min");
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toContain(
			"Today 52 min",
		);
		expect(document.querySelector("[data-testid=summary-words]")?.textContent).toContain("8,500");
		expect(document.querySelector("[data-testid=summary-speed]")?.textContent).toContain("250");
		expect(document.querySelector("[data-testid=summary-book]")?.textContent).toContain("41 → 50%");
	});

	it("shows the same today's minutes as the sidebar goal card (LESE-373)", async () => {
		view = await render(
			<>
				<SidebarGoalCard isCollapsed={false} />
				<SessionSummarySheet />
			</>,
		);
		await readAndClose(34 * MIN);
		const caption = document.querySelector("[data-testid=summary-time]")?.textContent ?? "";
		const card = document.querySelector("[data-testid=sidebar-goal-card-streak]")?.textContent;
		expect(caption).toMatch(/Today 52 min$/);
		expect(card).toBe("Today 52 min, no streak yet");
	});

	it("shows a page book's pages and time, never words or a speed (LESE-280)", async () => {
		bookData = {
			id: "b1",
			title: "Saga",
			wordCount: 200_000,
			wordPosition: 19_000,
			positionUnit: "page",
		};
		libraryBooks = [{ id: "b1", wordPosition: 19_000 }];
		view = await render(<SessionSummarySheet />);
		await readAndClose(14 * MIN, {
			...sitting(14 * MIN, "page"),
			wordsRead: 0,
			wpmAvg: null,
			startWord: wordPos(12_000),
			endWord: wordPos(19_000),
		});
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toContain("14 min");
		expect(document.querySelector("[data-testid=summary-pages]")?.textContent).toBe(
			"Pages7Page 20 of 200",
		);
		expect(document.querySelector("[data-testid=summary-words]")).toBeNull();
		expect(document.querySelector("[data-testid=summary-speed]")).toBeNull();
		expect(
			document.querySelector("[data-testid=summary-book]"),
			"pages, never a percent",
		).toBeNull();
		await click(view.getButton("Share card"));
		const tiles = sharedCards[0]?.tiles.map((t) => t.label);
		expect(tiles).toContain("Pages");
		expect(tiles).not.toContain("Words");
		expect(tiles).not.toContain("Book");
		expect(sharedCards[0]).not.toHaveProperty("progress.from");
		expect(tiles?.some((l) => l.includes("wpm"))).toBe(false);
	});

	it("shows the book's saved position after a jump the reader stayed at, not the sitting's end (LESE-238)", async () => {
		libraryBooks = [{ id: "b1", wordPosition: 60_000 }];
		view = await render(<SessionSummarySheet />);
		await readAndClose(4 * MIN);
		expect(document.querySelector("[data-testid=summary-book]")?.textContent).toContain("59 → 60%");
	});

	it("keeps the sittings' span for a series chapter, which the library list leaves out", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(34 * MIN);
		expect(document.querySelector("[data-testid=summary-book]")?.textContent).toContain("41 → 50%");
	});

	it("compares the sitting with the speed from before it", async () => {
		const now = Date.now();
		model = computeSpeedModel(
			[{ mode: "scroll", startedAt: now - 86_400_000, durationMs: 60 * MIN, wordsRead: 60 * 200 }],
			{ now },
		);
		view = await render(<SessionSummarySheet />);
		await readAndClose(30 * MIN);
		expect(modelWithout).toHaveBeenLastCalledWith(["s1"]);
		expect(document.querySelector("[data-testid=summary-speed-delta]")?.textContent).toBe(
			"↑50 vs avg",
		);
		// The chip wraps under the speed at 360 px instead of running over the tile (LESE-391).
		expect(
			document.querySelector("[data-testid=summary-speed-line]")?.className.split(" "),
		).toContain("flex-wrap");
	});

	it("shows an RSVP sitting's speed and the time it saved", async () => {
		const now = Date.now();
		model = computeSpeedModel(
			[{ mode: "scroll", startedAt: now - 86_400_000, durationMs: 60 * MIN, wordsRead: 60 * 200 }],
			{ now },
		);
		view = await render(<SessionSummarySheet />);
		await readAndClose(20 * MIN, sitting(20 * MIN, "rsvp", 400));
		expect(document.querySelector("[data-testid=summary-speed]")?.textContent).toContain(
			"RSVP speed",
		);
		const saved = document.querySelector("[data-testid=summary-time-saved]")?.textContent;
		expect(saved).toContain("Reading (200 wpm)");
		expect(saved).toContain("20 min");
	});

	it("opens at its full height, with no partial snap", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		const opened = drawerProps.filter((p) => p.open);
		expect(opened.length).toBeGreaterThan(0);
		for (const p of opened) {
			expect(p.snapPoints).toBeUndefined();
			expect(p.activeSnapPoint).toBeUndefined();
		}
	});

	it("stays closed under a minute", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(59_000);
		expect(sheet()).toBeNull();
	});

	it("stays closed while the setting is off", async () => {
		settings.showSessionSummary = false;
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(sheet()).toBeNull();
		settings.showSessionSummary = true;
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).toBeNull();
		await readAndClose(10 * MIN);
		expect(sheet()).not.toBeNull();
	});

	it("turns itself off with Don't show again", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		await click(view.getButton("Don't show again"));
		expect(saveSettings).toHaveBeenCalledWith({ showSessionSummary: false });
		expect(sheet()).toBeNull();
	});

	it("closes on Done", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		await click(view.getButton("Done"));
		expect(sheet()).toBeNull();
	});

	it("shows a milestone the visit reached, and none from before it", async () => {
		milestones = {
			reached: [
				{ kind: "words", threshold: 1_000_000, reachedAt: Date.now() - 5 * MIN },
				{ kind: "streak", threshold: 7, reachedAt: Date.now() - 3 * 86_400_000 },
			],
			next: [],
		};
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		const medals = document.querySelectorAll(
			"[data-testid=summary-milestones] [data-testid=milestone-medal]",
		);
		expect(medals).toHaveLength(1);
		expect(medals[0]?.textContent).toContain("1M");
	});

	it("shares a card with the cover, the title and the sitting's stats", async () => {
		milestones = {
			reached: [{ kind: "words", threshold: 1_000_000, reachedAt: Date.now() - 5 * MIN }],
			next: [],
		};
		view = await render(<SessionSummarySheet />);
		await readAndClose(34 * MIN);
		await click(view.getButton("Share card"));
		expect(document.querySelector("[data-testid=share-card-sheet]")).not.toBeNull();
		const card = sharedCards.at(-1);
		expect(card).toMatchObject({
			kind: "book",
			title: "Morning Star",
			cover: "data:image/png;base64,AA",
			hero: "34 min",
		});
		if (card?.kind !== "book") throw new Error("book card expected");
		expect(card.tiles.map((t) => [t.label, t.value])).toEqual([
			["wpm", "250"],
			["Words", "8.5k"],
			["Book", "+8.5%"],
			["words", "1M"],
		]);
	});

	it("waits for every figure before it opens", async () => {
		isTrendPending = true;
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(sheet()).toBeNull();
		isTrendPending = false;
		await view.rerender(<SessionSummarySheet />);
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toContain("10 min");
	});

	it("waits for a stale figure to refetch, then stays open through later refetches", async () => {
		isMilestonesFetching = true;
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(sheet()).toBeNull();
		isMilestonesFetching = false;
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).not.toBeNull();
		isMilestonesFetching = true;
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).not.toBeNull();
	});

	it("never opens later on a screen the user moved on to", async () => {
		isTrendPending = true;
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		pathname = "/tabs/stats";
		await view.rerender(<SessionSummarySheet />);
		isTrendPending = false;
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).toBeNull();
		pathname = "/tabs/library";
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).toBeNull();
		expect(drawerProps.some((p) => p.open)).toBe(false);
	});

	it("never opens when the user moved on while the sitting's writes were landing", async () => {
		pathname = "/tabs/reader/b1";
		view = await render(<SessionSummarySheet />);
		let land = () => {};
		holdSummaryUntil(new Promise<void>((resolve) => (land = resolve)));
		pathname = "/tabs/library";
		await view.rerender(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		pathname = "/tabs/stats";
		await view.rerender(<SessionSummarySheet />);
		await act(async () => land());
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).toBeNull();
		pathname = "/tabs/library";
		await view.rerender(<SessionSummarySheet />);
		expect(sheet()).toBeNull();
		expect(drawerProps.some((p) => p.open)).toBe(false);
	});

	it("opens on the screen the reader closed to, though the route arrives after the sitting", async () => {
		pathname = "/tabs/reader/b1";
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(sheet()).toBeNull();
		pathname = "/tabs/library";
		await view.rerender(<SessionSummarySheet />);
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toContain("10 min");
	});

	it("opens while the book's own row refetches: its title and cover stay", async () => {
		isBookFetching = true;
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(sheet()?.textContent).toContain("Morning Star");
	});

	it("shows a minute goal as a met goal row, and the Time tile without a goal bar", async () => {
		goalPlan = plan({
			dailyMinutes: 11,
			isTodayMet: true,
			progressToday: { words: 0, percent: 0, minutes: 15.4 },
		});
		view = await render(<SessionSummarySheet />);
		await readAndClose(15 * MIN);
		const row = document.querySelector("[data-testid=summary-goal]");
		expect(row?.textContent).toBe("Goal 15 / 11 minMet");
		expect(row?.getAttribute("data-met")).toBe("true");
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toBe(
			"Time15 minToday 52 min",
		);
	});

	it("shows a minute goal's full minutes past the goal, in hours past an hour", async () => {
		goalPlan = plan({
			dailyMinutes: 30,
			isTodayMet: true,
			progressToday: { words: 0, percent: 0, minutes: 75 },
		});
		view = await render(<SessionSummarySheet />);
		await readAndClose(15 * MIN);
		expect(document.querySelector("[data-testid=summary-goal]")?.textContent).toBe(
			"Goal 1h\u00a015m / 30\u00a0minMet",
		);
	});

	it("shows the sitting, today and a minute goal in Stats' hours past an hour", async () => {
		periodMinutes = 80;
		goalPlan = plan({
			dailyMinutes: 90,
			isTodayMet: false,
			progressToday: { words: 0, percent: 0, minutes: 80 },
		});
		view = await render(<SessionSummarySheet />);
		await readAndClose(75 * MIN);
		expect(document.querySelector("[data-testid=summary-goal]")?.textContent).toBe(
			"Goal 1h\u00a020m / 1h\u00a030m",
		);
		expect(document.querySelector("[data-testid=summary-time]")?.textContent).toBe(
			"Time1h 15mToday 1h 20m",
		);
	});

	it("shows a percent goal's progress and its pace", async () => {
		goalPlan = plan({
			isTodayMet: true,
			progressToday: { words: 0, percent: 3.3, minutes: 0 },
			dailyTarget: { words: 0, percent: 3.3, minutes: 0 },
		});
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(document.querySelector("[data-testid=summary-goal]")?.textContent).toMatch(
			/^3\.3% \/ 3\.3% today · on track .+Met$/,
		);
	});

	it("opens the Speed tab from the speed tile", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		const tile = document.querySelector("[data-testid=summary-speed]");
		if (!(tile instanceof HTMLButtonElement)) throw new Error("speed tile is no button");
		expect(tile.querySelector(".lucide-chevron-right")).not.toBeNull();
		expect(document.querySelector("[data-testid=summary-time] .lucide-chevron-right")).toBeNull();
		await click(tile);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/stats", search: { tab: "speed" } });
		expect(sheet()).toBeNull();
	});

	it("keeps only Share card and Done in the footer", async () => {
		view = await render(<SessionSummarySheet />);
		await readAndClose(10 * MIN);
		expect(view.getButton("Share card")).toBeTruthy();
		expect(view.getButton("Done")).toBeTruthy();
		expect(sheet()?.textContent).not.toContain("Speed tab");
	});
});
