import type { OwnSocialProfile, ProfileSelectedStats } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	patches: [] as unknown[],
	fail: false,
	syncStats: true,
	selected: undefined as ProfileSelectedStats | undefined,
}));

vi.mock("@/components/toast", () => ({ toast: { error: () => {} } }));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSettings: () => ({ data: { syncStats: state.syncStats } }) },
}));
vi.mock("@/services/social/profile", () => ({
	SAVE_FAILED_MESSAGE: "failed",
	useUpdateSocialProfile: () => ({
		mutate: (patch: unknown, opts: { onSuccess?: () => void; onError?: () => void }) => {
			state.patches.push(patch);
			if (state.fail) opts.onError?.();
			else opts.onSuccess?.();
		},
	}),
}));
vi.mock("@/services/social/profile-view", () => ({
	deviceTimeZone: () => "Europe/Berlin",
	useProfileView: () => ({
		isPending: false,
		data: { sections: { selectedStats: state.selected } },
	}),
}));

const { SocialProfileStats } = await import("../social-profile-stats");

const profile = (overrides: Partial<OwnSocialProfile> = {}) =>
	({ userId: "me", timeZone: "Europe/Berlin", ...overrides }) as OwnSocialProfile;

let view: Rendered | undefined;
beforeEach(() => {
	state.patches = [];
	state.fail = false;
	state.syncStats = true;
	state.selected = undefined;
});
afterEach(() => view?.unmount());

const chip = (key: string) =>
	view?.container.querySelector<HTMLButtonElement>(`[data-testid=profile-stat-${key}]`);

describe("SocialProfileStats", () => {
	it("starts from books finished and words read, never the streak", async () => {
		view = await render(<SocialProfileStats profile={profile()} disabled={false} />);
		expect(chip("booksFinished")?.getAttribute("aria-pressed")).toBe("true");
		expect(chip("wordsRead")?.getAttribute("aria-pressed")).toBe("true");
		expect(chip("currentStreak")?.getAttribute("aria-pressed")).toBe("false");
	});

	it("saves the whole selection in a fixed order, building on quick taps", async () => {
		view = await render(<SocialProfileStats profile={profile()} disabled={false} />);
		await act(async () => chip("currentStreak")?.click());
		await act(async () => chip("booksFinished")?.click());
		expect(state.patches).toEqual([
			{ profileStats: ["booksFinished", "wordsRead", "currentStreak"] },
			{ profileStats: ["wordsRead", "currentStreak"] },
		]);
	});

	it("sends the device zone along when the stored one differs", async () => {
		view = await render(
			<SocialProfileStats profile={profile({ timeZone: "UTC" })} disabled={false} />,
		);
		await act(async () => view?.getButton("All time").click());
		expect(state.patches).toEqual([{ profileStatsPeriod: "all", timeZone: "Europe/Berlin" }]);
	});

	it("puts the chip back when the save fails", async () => {
		state.fail = true;
		view = await render(<SocialProfileStats profile={profile()} disabled={false} />);
		await act(async () => chip("readingTime")?.click());
		expect(chip("readingTime")?.getAttribute("aria-pressed")).toBe("false");
	});

	it("says time, speed and streak can't show while stats sync is off", async () => {
		state.syncStats = false;
		view = await render(
			<SocialProfileStats profile={profile({ profileStats: ["wordsRead"] })} disabled={false} />,
		);
		expect(view.container.querySelector("[data-testid=profile-stats-sync-off]")).toBeNull();
		await act(async () => chip("readingSpeed")?.click());
		expect(view.text()).toContain("reading time, speed and streak can't appear");
	});

	it("shows the time zone and a live example of what friends see", async () => {
		state.selected = { period: "year", booksFinished: 3, readingSpeedWpm: 280 };
		view = await render(<SocialProfileStats profile={profile()} disabled={false} />);
		expect(view.text()).toContain("Europe/Berlin");
		const example = view.container.querySelector("[data-testid=profile-stats-example]");
		expect(example?.textContent).toContain("Finished this year");
		expect(example?.textContent).toContain("280 wpm");
	});

	it("explains an empty selection", async () => {
		view = await render(
			<SocialProfileStats profile={profile({ profileStats: [] })} disabled={false} />,
		);
		expect(view.text()).toContain("friends don't see your reading stats or milestones");
		expect(view.container.querySelector("[data-testid=profile-stats-example]")).toBeNull();
	});
});
