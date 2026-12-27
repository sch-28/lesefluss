import type { OwnSocialProfile } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	patches: [] as unknown[],
	onValueChange: (_v: string) => {},
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/components/app-shell/toggle-row", () => ({
	ToggleRow: (p: {
		title: string;
		checked: boolean;
		disabled?: boolean;
		onCheckedChange: (v: boolean) => void;
	}) => (
		<button type="button" disabled={p.disabled} onClick={() => p.onCheckedChange(!p.checked)}>
			{p.title}
		</button>
	),
}));
vi.mock("@lesefluss/ui/radio-group", () => ({
	RadioGroup: ({
		children,
		onValueChange,
	}: {
		children: React.ReactNode;
		onValueChange: (v: string) => void;
	}) => {
		state.onValueChange = onValueChange;
		return <div>{children}</div>;
	},
	RadioGroupItem: ({ value }: { value: string }) => (
		<button type="button" onClick={() => state.onValueChange(value)}>
			{`radio-${value}`}
		</button>
	),
}));
vi.mock("@/components/confirm-dialog", () => ({
	ConfirmDialog: (p: { open: boolean; confirmLabel: string; onConfirm: () => void }) =>
		p.open ? (
			<button type="button" onClick={p.onConfirm}>
				{p.confirmLabel}
			</button>
		) : null,
}));
vi.mock("@/components/toast", () => ({ toast: { error: () => {} } }));
vi.mock("@/services/social/profile", () => ({
	SAVE_FAILED_MESSAGE: "failed",
	useUpdateSocialProfile: () => ({ mutate: (patch: unknown) => state.patches.push(patch) }),
}));

vi.mock("../social-profile-stats", () => ({
	SocialProfileStats: () => <div data-testid="profile-stats-selection" />,
}));

const { SocialVisibility } = await import("../social-visibility");

const profile = (overrides: Partial<OwnSocialProfile> = {}) =>
	({
		userId: "me",
		visibility: "friends",
		showCurrentlyReading: true,
		showFinished: true,
		showStats: true,
		showMilestones: true,
		showHighlights: false,
		feedEnabled: true,
		shareLiveReading: true,
		...overrides,
	}) as OwnSocialProfile;

let view: Rendered | undefined;
beforeEach(() => {
	state.patches = [];
});
afterEach(() => view?.unmount());

const click = (name: string | RegExp) => act(async () => view?.getButton(name).click());

describe("Who sees what", () => {
	it("saves each switch on its own, at once", async () => {
		view = await render(<SocialVisibility profile={profile()} />);
		await click("Currently reading");
		await click("Finished books");
		await click("Reading stats");
		await click("Milestones");
		await click("Shared highlights");
		await click("Share live reading activity");
		await click("radio-private");
		expect(state.patches).toEqual([
			{ showCurrentlyReading: false },
			{ showFinished: false },
			{ showStats: false },
			{ showMilestones: false },
			{ showHighlights: true },
			{ shareLiveReading: false },
			{ visibility: "private" },
		]);
	});

	it("asks before turning the activity feed off", async () => {
		view = await render(<SocialVisibility profile={profile()} />);
		await click(/Share my reading activity/);
		expect(state.patches).toEqual([]);
		await click("Stop sharing");
		expect(state.patches).toEqual([{ feedEnabled: false }]);
	});

	it("turns the feed on without asking", async () => {
		view = await render(<SocialVisibility profile={profile({ feedEnabled: false })} />);
		await click(/Share my reading activity/);
		expect(state.patches).toEqual([{ feedEnabled: true }]);
	});

	it("keeps Milestones off while stats are hidden", async () => {
		view = await render(<SocialVisibility profile={profile({ showStats: false })} />);
		expect(view.getButton("Milestones").disabled).toBe(true);
	});

	it("shows the stat selection only while reading stats are shown", async () => {
		view = await render(<SocialVisibility profile={profile()} />);
		expect(view.container.querySelector("[data-testid=profile-stats-selection]")).not.toBeNull();
		view.unmount();
		view = await render(<SocialVisibility profile={profile({ showStats: false })} />);
		expect(view.container.querySelector("[data-testid=profile-stats-selection]")).toBeNull();
	});
});
