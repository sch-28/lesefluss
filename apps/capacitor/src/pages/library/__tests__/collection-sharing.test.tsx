import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { CollectionSlot } from "../ordered-collection";

const state = vi.hoisted(() => ({
	isLoggedIn: true,
	shares: { sent: [] as unknown[], received: [] as unknown[] },
	friends: [] as unknown[],
	share: vi.fn(),
	revoke: vi.fn(),
	apply: vi.fn(),
	remove: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: ({ open, children }: { open: boolean; children?: React.ReactNode }) =>
			open ? <div>{children}</div> : null,
		DrawerContent: Pass,
		DrawerFooter: Pass,
		DrawerHeader: Pass,
		DrawerTitle: Pass,
	};
});
vi.mock("../../../contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: state.isLoggedIn }),
}));
vi.mock("@/components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../../components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: { useDeleteCollection: () => ({ mutate: state.remove }) },
}));
vi.mock("@/services/social/friends", () => ({
	useRelationships: () => ({ data: { friends: state.friends }, isPending: false, isError: false }),
}));
vi.mock("@/services/social/shares", () => ({
	shareErrorReason: (err: { reason?: string }) => err.reason,
}));
const sharesMock = vi.hoisted(() => () => ({
	collectionShareFailureMessage: (err: { reason?: string }) => `failed: ${err.reason}`,
	useCollectionShares: (enabled: boolean) => ({ data: enabled ? state.shares : undefined }),
	useShareCollection: () => ({ mutate: state.share, isPending: false }),
	useRevokeCollectionShare: () => ({ mutate: state.revoke, isPending: false }),
	useApplyCollectionShareUpdate: () => ({ mutate: state.apply, isPending: false }),
}));
vi.mock("@/services/social/collection-shares", sharesMock);
vi.mock("../../../services/social/collection-shares", sharesMock);

const { useCollectionSharing } = await import("../use-collection-sharing");

const anna = { userId: "anna", name: "Anna", handle: "anna", avatarUrl: null };
const SHA = "a".repeat(64);
const slots: CollectionSlot[] = [
	{
		kind: "entry",
		entry: { id: "e1", title: "Guards! Guards!", sourceSha256: SHA } as never,
		index: 1,
	},
	{
		kind: "entry",
		entry: { id: "e2", title: "Men at Arms", sourceSha256: null } as never,
		index: 2,
	},
];

function Page({ ordered = true }: { ordered?: boolean }) {
	const sharing = useCollectionSharing({ id: "c1", name: "City Watch", ordered }, slots);
	return (
		<div>
			{sharing.headerAction && (
				<button type="button" onClick={sharing.headerAction.onClick}>
					{sharing.headerAction.label}
				</button>
			)}
			<p data-testid="eyebrow">{sharing.sharedBy}</p>
			{sharing.updateBanner}
			{sharing.sheet}
		</div>
	);
}

describe("sharing on a collection's page", () => {
	let view: Rendered;
	const click = (name: string | RegExp) => act(async () => view.getButton(name).click());
	const pickAnna = () =>
		act(async () => {
			(view.container.querySelector('input[type="radio"]') as HTMLInputElement).click();
		});

	beforeEach(() => {
		state.isLoggedIn = true;
		state.shares = { sent: [], received: [] };
		state.friends = [anna];
		for (const fn of [state.share, state.revoke, state.apply, state.remove]) fn.mockReset();
	});
	afterEach(() => view?.unmount());

	it("offers Share only on an ordered collection of a signed-in reader", async () => {
		view = await render(<Page ordered={false} />);
		expect(view.queryButton("Share collection")).toBeNull();
		view.unmount();
		state.isLoggedIn = false;
		view = await render(<Page />);
		expect(view.queryButton("Share collection")).toBeNull();
	});

	it("says what goes and what does not, and sends titles, numbers and hashes only", async () => {
		view = await render(<Page />);
		await click("Share collection");
		expect(view.text()).toContain("2 titles, numbers and the order");
		expect(view.text()).toContain("No files, no pictures, no storage links.");
		expect(view.getButton("Share").disabled).toBe(true);
		await pickAnna();
		await click("Share with Anna");
		expect(state.share).toHaveBeenCalledTimes(1);
		expect(state.share.mock.calls[0]?.[0]).toEqual({
			recipientId: "anna",
			collectionId: "c1",
			name: "City Watch",
			entries: [
				{ title: "Guards! Guards!", number: 1, sourceSha256: SHA },
				{ title: "Men at Arms", number: 2, sourceSha256: null },
			],
			confirmRights: undefined,
		});
	});

	it("asks for the consent once the server wants it, then sends it", async () => {
		view = await render(<Page />);
		await click("Share collection");
		await pickAnna();
		await click("Share with Anna");
		await act(async () => state.share.mock.calls[0]?.[1].onError({ reason: "consent_required" }));
		expect(view.text()).toContain("I may share this list");
		expect(view.getButton("Share with Anna").disabled).toBe(true);
		await act(async () => {
			(view.container.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
		});
		await click("Share with Anna");
		expect(state.share.mock.calls[1]?.[0]).toMatchObject({ confirmRights: true });
	});

	it("shows a refusal in the sheet", async () => {
		view = await render(<Page />);
		await click("Share collection");
		await pickAnna();
		await click("Share with Anna");
		await act(async () => state.share.mock.calls[0]?.[1].onError({ reason: "suspended" }));
		expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("failed: suspended");
	});

	it("sends an update or stops sharing with a friend who already has the list", async () => {
		state.shares.sent = [
			{ shareId: "s1", collectionId: "c1", recipient: anna, state: "accepted", version: 1 },
		];
		view = await render(<Page />);
		await click("Share collection");
		expect(view.text()).toContain("Has this list");
		await pickAnna();
		expect(view.queryButton("Send update to Anna")).not.toBeNull();
		await click("Stop sharing with Anna");
		expect(state.revoke.mock.calls[0]?.[0]).toBe("s1");
	});

	it("a friend's copy names its sender, offers the update and cannot be shared on", async () => {
		state.shares.received = [
			{
				shareId: "s9",
				sender: anna,
				state: "accepted",
				copyCollectionId: "c1",
				updatedAt: Date.UTC(2026, 10, 27, 12),
				updateAvailable: true,
			},
		];
		view = await render(<Page />);
		expect(view.container.querySelector('[data-testid="eyebrow"]')?.textContent).toMatch(
			/^Shared by Anna · /,
		);
		expect(view.queryButton("Share collection")).toBeNull();
		await click("Apply update");
		expect(state.apply.mock.calls[0]?.[0]).toEqual({ shareId: "s9", copyCollectionId: "c1" });
		expect(state.remove).not.toHaveBeenCalled();
	});

	it("deletes a copy whose list was taken down", async () => {
		state.shares.received = [
			{
				shareId: "s9",
				sender: null,
				state: "removed",
				copyCollectionId: "c1",
				updatedAt: 1,
				updateAvailable: false,
			},
		];
		view = await render(<Page />);
		expect(state.remove).toHaveBeenCalledWith("c1");
		expect(view.queryButton("Apply update")).toBeNull();
	});
});
