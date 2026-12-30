import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShareCardData } from "../../../../services/share-card/render";
import { type Rendered, render } from "../../../../test/render";

const state = vi.hoisted(() => ({
	totals: { minutes: 90, words: 20_000, booksFinished: 1 },
	ranges: [] as [number, number][],
	titlesEnabled: [] as boolean[],
	last: null as { card: ShareCardData | null; empty: string | null; withHandle?: boolean } | null,
	pace: { wpm: 260, source: "measured" },
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		children,
		className,
	}: {
		to: string;
		children: React.ReactNode;
		className?: string;
	}) => (
		<a href={to} className={className}>
			{children}
		</a>
	),
}));

vi.mock("../../../../services/db/hooks", () => ({
	queryHooks: {
		useStatsPeriodTotals: (start: number, end: number) => {
			state.ranges.push([start, end]);
			return { isPending: false, data: state.totals };
		},
		useStatsSpeedModel: () => ({
			isPending: false,
			data: { reading: { wpm: 240, source: "measured" }, pace: state.pace },
		}),
		useStatsStreak: () => ({ isPending: false, data: { current: 2 } }),
		useStatsFinishedTitles: (_s: number, _e: number, enabled: boolean) => {
			state.titlesEnabled.push(enabled);
			return { isPending: false, data: ["Morning Star"] };
		},
	},
}));
vi.mock("../../../../components/share-card/share-card-sheet", () => ({
	ShareCardSheet: (p: {
		card: ShareCardData | null;
		empty?: string | null;
		withHandle?: boolean;
		header?: React.ReactNode;
		children?: React.ReactNode;
	}) => {
		state.last = { card: p.card, empty: p.empty ?? null, withHandle: p.withHandle };
		return (
			<div>
				{p.header}
				{p.children}
			</div>
		);
	},
}));
vi.mock("@lesefluss/ui/segmented-control", () => ({
	SELECTED_TINT: "",
	SegmentedControl: (p: {
		options: { value: string; label: string }[];
		onValueChange: (v: string) => void;
	}) => (
		<div>
			{p.options.map((o) => (
				<button key={o.value} type="button" onClick={() => p.onValueChange(o.value)}>
					{o.label}
				</button>
			))}
		</div>
	),
}));
vi.mock("@lesefluss/ui/switch", () => ({
	Switch: (p: { checked: boolean; onCheckedChange: (v: boolean) => void }) => (
		<button
			type="button"
			aria-label="Show book titles"
			onClick={() => p.onCheckedChange(!p.checked)}
		>
			titles
		</button>
	),
}));

const { ShareStatsSheet } = await import("../share-stats-button");

let view: Rendered | undefined;
beforeEach(() => {
	localStorage.clear();
	state.totals = { minutes: 90, words: 20_000, booksFinished: 1 };
	state.ranges = [];
	state.titlesEnabled = [];
	state.last = null;
	state.pace = { wpm: 260, source: "measured" };
});
afterEach(() => view?.unmount());

const NOW = new Date(2026, 11, 20, 15).getTime();
const stats = () => {
	const card = state.last?.card;
	if (card?.kind !== "stats") throw new Error("expected a stats card");
	return card;
};

describe("ShareStatsSheet", () => {
	it("draws this year's card without a handle or titles by default", async () => {
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		expect(state.ranges.at(-1)).toEqual([new Date(2026, 0, 1).getTime(), NOW]);
		expect(state.last?.withHandle).toBe(false);
		expect(stats().kicker).toBe("Reading · 2026");
		expect(stats().titles).toEqual([]);
		expect(state.titlesEnabled.at(-1)).toBe(false);
	});

	it("switches to this month and remembers the choice and titles on the device", async () => {
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		await act(async () => view?.getButton("This month").click());
		await act(async () => view?.getButton("Show book titles").click());
		expect(state.ranges.at(-1)).toEqual([new Date(2026, 11, 1).getTime(), NOW]);
		expect(stats().titles).toEqual(["Morning Star"]);
		view.unmount();
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		expect(state.ranges.at(-1)?.[0]).toBe(new Date(2026, 11, 1).getTime());
		expect(stats().titles).toEqual(["Morning Star"]);
	});

	it("says so and draws nothing for a period without reading", async () => {
		state.totals = { minutes: 0, words: 0, booksFinished: 0 };
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		expect(state.last?.card).toBeNull();
		expect(state.last?.empty).toContain("No reading this year");
	});

	it("toggles a stat chip in and out of the card", async () => {
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		await act(async () => view?.getButton("Reading speed").click());
		expect(stats().tiles).toContainEqual({ label: "Speed", value: "260 wpm" });
		await act(async () => view?.getButton("Books finished").click());
		expect(stats().hero?.label).toBe("Words read");
	});

	it("shows the measured pace as the speed, never a speed test's result", async () => {
		state.pace = { wpm: 310, source: "test" };
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		await act(async () => view?.getButton("Reading speed").click());
		expect(stats().tiles.map((t) => t.label)).not.toContain("Speed");
	});

	it("links to the profile stat selection, which the card does not change", async () => {
		view = await render(<ShareStatsSheet now={NOW} onClose={() => {}} />);
		const link = view.container.querySelector('a[href="/tabs/settings/social/visibility"]');
		expect(link?.textContent).toContain("Choose what friends see on your profile");
	});
});
