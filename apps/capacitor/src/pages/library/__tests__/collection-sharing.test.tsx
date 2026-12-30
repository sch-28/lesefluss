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
	setTogether: vi.fn(),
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

const readsMock = vi.hoisted(() => () => ({
	collectionReadFailureMessage: () => "failed",
	useSetCollectionRead: () => ({ mutate: state.setTogether, isPending: false }),
}));
vi.mock("../../../services/social/collection-reads", readsMock);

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
			{sharing.togetherActions.map((a) => (
				<button key={a.label} type="button" onClick={a.onClick}>
					{a.label}
				</button>
			))}
			<p data-testid="together">
				{sharing.together.map((t) => `${t.friend?.name}:${t.state}`).join(",")}
			</p>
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
			view.container.querySelector<HTMLButtonElement>('[role="radio"]')?.click();
		});

	beforeEach(() => {
		state.isLoggedIn = true;
		state.shares = { sent: [], received: [] };
		state.friends = [anna];
		for (const fn of [state.share, state.revoke, state.apply, state.remove, state.setTogether]) {
			fn.mockReset();
		}
	});
	afterEach(() => view?.unmount());

	it("offers Share on any own collection of a signed-in reader, unordered too (LESE-390)", async () => {
		view = await render(<Page ordered={false} />);
		expect(view.queryButton("Share collection")).not.toBeNull();
		view.unmount();
		state.isLoggedIn = false;
		view = await render(<Page />);
		expect(view.queryButton("Share collection")).toBeNull();
	});

	it("says what goes and what does not, and sends titles, numbers and hashes only", async () => {
		view = await render(<Page />);
		await click("Share collection");
		expect(view.text()).toContain("2 titles, numbers and the order");
		expect(view.text()).toContain(
			"No files and no pictures are sent, and no links to your cloud storage unless you include them below.",
		);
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
		const consent = [...view.container.querySelectorAll("label")].find((l) =>
			l.textContent?.includes("I may share this list"),
		);
		await act(async () => consent?.querySelector("input")?.click());
		await click("Share with Anna");
		expect(state.share.mock.calls[1]?.[0]).toMatchObject({ confirmRights: true });
	});

	it("Read together on an unshared list opens the sheet with the ask ticked", async () => {
		view = await render(<Page />);
		await click("Read together");
		const ask = view.container.querySelector(
			'[data-testid="share-collection-together"] input',
		) as HTMLInputElement;
		expect(ask.checked).toBe(true);
		await pickAnna();
		await click("Share with Anna");
		expect(state.share.mock.calls[0]?.[0]).toMatchObject({ readTogether: true });
	});

	it("offers Read together on an unordered collection too (LESE-391)", async () => {
		view = await render(<Page ordered={false} />);
		await click("Read together");
		const ask = view.container.querySelector(
			'[data-testid="share-collection-together"] input',
		) as HTMLInputElement;
		expect(ask.checked).toBe(true);
	});

	it("a plain share sends no ask", async () => {
		view = await render(<Page />);
		await click("Share collection");
		await pickAnna();
		await click("Share with Anna");
		expect(state.share.mock.calls[0]?.[0].readTogether).toBeUndefined();
	});

	it("asks the friend who holds the list, and shows a running read instead of the ask", async () => {
		state.shares.sent = [
			{ shareId: "s1", collectionId: "c1", recipient: anna, state: "accepted", version: 1 },
		];
		view = await render(<Page />);
		await click("Read together");
		expect(state.setTogether.mock.calls[0]?.[0]).toEqual({ shareId: "s1", action: "invite" });
		view.unmount();

		state.shares.sent = [
			{
				shareId: "s1",
				collectionId: "c1",
				recipient: anna,
				state: "accepted",
				version: 1,
				together: "active",
			},
		];
		view = await render(<Page />);
		expect(view.queryButton("Read together")).toBeNull();
		expect(view.container.querySelector('[data-testid="together"]')?.textContent).toBe(
			"Anna:active",
		);
		await click("Share collection");
		await pickAnna();
		const together = view.container.querySelector('[data-testid="share-collection-together"]');
		expect(together?.textContent).toContain("Already asked to read it together");
		expect(together?.querySelector("input")?.disabled).toBe(true);
	});

	it("on a friend's copy, Read together asks its sender", async () => {
		state.shares.received = [
			{
				shareId: "s9",
				sender: anna,
				state: "accepted",
				copyCollectionId: "c1",
				updatedAt: 1,
				updateAvailable: false,
			},
		];
		view = await render(<Page />);
		await click("Read together");
		expect(state.setTogether.mock.calls[0]?.[0]).toEqual({ shareId: "s9", action: "invite" });
	});

	it("offers no ask on a copy whose sender can no longer share it", async () => {
		state.shares.received = [
			{
				shareId: "s9",
				sender: null,
				state: "accepted",
				copyCollectionId: "c1",
				updatedAt: 1,
				updateAvailable: false,
			},
		];
		view = await render(<Page />);
		expect(view.queryButton("Read together")).toBeNull();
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
		await click("Stop sharing");
		expect(state.revoke).not.toHaveBeenCalled();
		const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]");
		expect(dialog()?.textContent).toContain("Stop sharing with Anna?");
		expect(dialog()?.textContent).toContain("Anna keeps their copy of the list as it is now");
		const confirm = [...(dialog()?.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent?.trim() === "Stop sharing",
		);
		await act(async () => confirm?.click());
		expect(state.revoke.mock.calls[0]?.[0]).toBe("s1");
	});

	it("names a withdrawn offer and an ended read in the stop confirmation, and Cancel sends nothing", async () => {
		state.shares.sent = [
			{
				shareId: "s2",
				collectionId: "c1",
				recipient: anna,
				state: "pending",
				version: 1,
				together: { state: "asked" },
			},
		];
		view = await render(<Page />);
		await click("Share collection");
		await pickAnna();
		await click("Stop sharing");
		const dialog = document.querySelector<HTMLElement>("[role=alertdialog]");
		expect(dialog?.textContent).toContain("The offer is withdrawn");
		expect(dialog?.textContent).toContain("Reading it together ends too.");
		const cancel = [...(dialog?.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent?.trim() === "Cancel",
		);
		await act(async () => cancel?.click());
		expect(document.querySelector("[role=alertdialog]")).toBeNull();
		expect(state.revoke).not.toHaveBeenCalled();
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
