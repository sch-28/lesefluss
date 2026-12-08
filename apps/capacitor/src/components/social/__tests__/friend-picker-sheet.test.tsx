import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const relationships = vi.hoisted(() => ({ enabled: [] as boolean[] }));

vi.mock("@lesefluss/ui/drawer", async () => {
	const { drawerModule } = await import("../../../test/overlay-mocks");
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ...drawerModule, DrawerFooter: Pass };
});
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/services/social/friends", () => ({
	useRelationships: (enabled: boolean) => {
		relationships.enabled.push(enabled);
		return {
			isPending: false,
			isError: false,
			isSuccess: true,
			data: { friends: [{ userId: "anna", name: "Anna", handle: "anna", avatarUrl: null }] },
		};
	},
}));

const { FriendPickerSheet } = await import("../friend-picker-sheet");

describe("picking friends while the storage read runs (LESE-391)", () => {
	let view: Rendered | undefined;
	beforeEach(() => {
		relationships.enabled = [];
	});
	afterEach(() => view?.unmount());

	const sheet = (blocker: React.ReactNode) => (
		<FriendPickerSheet
			isOpen
			onClose={() => {}}
			title="Read together"
			intro="Pick friends"
			blocker={blocker}
			maxSelected={3}
			submitLabel="Invite"
			pendingLabel="Inviting…"
			isPending={false}
			error={null}
			onSubmit={() => {}}
		/>
	);

	it("loads the friends meanwhile under a read's note, so the list is there when it ends", async () => {
		view = await render(sheet(<div data-testid="read-note">Reading the file…</div>));
		expect(relationships.enabled.at(-1)).toBe(true);
		expect(view.text()).toContain("Reading the file…");
		expect(view.text()).not.toContain("Anna");
		await view.rerender(sheet(undefined));
		expect(view.text()).toContain("Anna");
	});

	it("loads nothing behind a text blocker, which stays", async () => {
		view = await render(sheet("Sign in to read together."));
		expect(relationships.enabled.length).toBeGreaterThan(0);
		expect(relationships.enabled.every((enabled) => !enabled)).toBe(true);
		expect(view.text()).toContain("Sign in to read together.");
	});
});

describe("a friend ticked from the start (LESE-388)", () => {
	let view: Rendered | undefined;
	afterEach(() => view?.unmount());

	it("submits the friend the sheet opened with, without a tap, never one no longer listed", async () => {
		const onSubmit = vi.fn();
		view = await render(
			<FriendPickerSheet
				isOpen
				onClose={() => {}}
				title="Read together"
				intro="Pick friends"
				initialSelected={["anna", "gone"]}
				maxSelected={3}
				submitLabel="Invite"
				pendingLabel="Inviting…"
				isPending={false}
				error={null}
				onSubmit={onSubmit}
			/>,
		);
		await act(() => view?.getButton(/Invite/).click());
		expect(onSubmit).toHaveBeenCalledWith(["anna"]);
	});
});
