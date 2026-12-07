import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	shares: {
		data: undefined as unknown,
		isPending: false,
	},
	share: vi.fn(),
	hasPlaces: false,
	storageFrom: undefined as ReadonlySet<string> | undefined,
	needsRead: false,
	fingerprints: { kind: "ready" } as
		| { kind: "ready" }
		| { kind: "running"; percent: number | null; done: number; count: number }
		| { kind: "failed"; code: string; bookId: string },
}));

vi.mock("@/components/connectors/storage-fingerprint-note", async (original) => ({
	...(await original<typeof import("@/components/connectors/storage-fingerprint-note")>()),
	needsStorageFingerprint: () => state.needsRead,
	useStorageFingerprints: () => ({
		state: state.fingerprints,
		shas: new Map(),
		retry: () => {},
	}),
}));

vi.mock("@lesefluss/ui/drawer", async () => {
	const { drawerModule } = await import("../../../test/overlay-mocks");
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ...drawerModule, DrawerFooter: Pass };
});
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@/services/social/collection-share-copy", () => ({
	sharedEntriesOf: (_slots: unknown, storageFrom?: ReadonlySet<string>) => {
		if (storageFrom) state.storageFrom = storageFrom;
		return [
			{
				title: "Guards! Guards!",
				number: 1,
				...(state.hasPlaces && storageFrom?.has("a1b2c3d4")
					? { storage: { connectorId: "a1b2c3d4", path: "watch/guards.cbz" } }
					: {}),
			},
		];
	},
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: {
		useConnections: () => ({
			data: [
				{ id: "a1b2c3d4", sharedBy: null },
				{ id: "99887766", sharedBy: "someone" },
			],
		}),
	},
}));
vi.mock("@/services/social/collection-shares", () => ({
	collectionShareFailureMessage: () => "failed",
	useCollectionShares: () => state.shares,
	useShareCollection: () => ({ mutate: state.share, isPending: false }),
	useRevokeCollectionShare: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/services/social/friends", () => ({
	useRelationships: () => ({
		isPending: false,
		isError: false,
		data: {
			friends: [
				{ userId: "anna", name: "Anna", handle: "anna", avatarUrl: null },
				{ userId: "ben", name: "Ben", handle: "ben", avatarUrl: null },
			],
		},
	}),
}));
vi.mock("@/components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { ShareCollectionSheet } = await import("../share-collection-sheet");
const { fingerprintFailureText, LONGEST_FINGERPRINT_FAILURE } = await import(
	"@/components/connectors/storage-fingerprint-note"
);

const sentToBen = {
	shareId: "s1",
	collectionId: "c1",
	recipient: { userId: "ben", name: "Ben", handle: "ben", avatarUrl: null },
	state: "accepted",
	version: 1,
	updatedAt: 0,
	together: "active",
};

describe("sharing a list with a friend", () => {
	let view: Rendered;
	const show = () =>
		render(
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="City Watch"
				slots={[]}
			/>,
		);
	const radio = (name: string) =>
		view.container.querySelector<HTMLButtonElement>(
			`[role="radio"][id="share-collection-recipient-${name}"]`,
		);
	const missing = () =>
		view.container.querySelector('[data-testid="share-collection-missing"]')?.textContent;
	const consent = () =>
		view.container.querySelector<HTMLInputElement>(
			'[data-testid="share-collection-consent"] input',
		);
	const stopButton = () =>
		[...view.container.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Stop sharing"),
		);

	beforeEach(() => {
		state.shares = {
			data: { sent: [sentToBen], received: [], rightsConfirmed: false },
			isPending: false,
		};
		state.share.mockReset();
		state.hasPlaces = false;
		state.storageFrom = undefined;
		state.needsRead = false;
		state.fingerprints = { kind: "ready" };
	});
	afterEach(() => view?.unmount());

	it("picks a friend with the app's radio, and the rows around it stay as they are", async () => {
		view = await show();
		expect(view.container.querySelector('input[type="radio"]')).toBeNull();
		expect(radio("anna")?.getAttribute("aria-checked")).toBe("false");
		const rowsBefore = view.container.querySelectorAll("label, button, p").length;
		expect(stopButton()?.className).toContain("invisible");
		const what = view.container.querySelector('[data-testid="share-collection-what"]')?.textContent;
		await act(async () => radio("ben")?.click());
		expect(radio("ben")?.getAttribute("aria-checked")).toBe("true");
		expect(view.container.querySelectorAll("label, button, p").length).toBe(rowsBefore);
		expect(stopButton()?.className).not.toContain("invisible");
		expect(stopButton()?.textContent).toBe("Stop sharing with Ben");
		expect(view.container.querySelector('[data-testid="share-collection-what"]')?.textContent).toBe(
			what,
		);
		const together = view.container.querySelector<HTMLInputElement>(
			'[data-testid="share-collection-together"] input',
		);
		expect(together?.disabled).toBe(true);
		expect(together?.className).toContain("accent-primary");
	});

	it("shows the rights box from the start and says what is missing until Share can go", async () => {
		view = await show();
		expect(consent()).not.toBeNull();
		expect(consent()?.className).toContain("accent-primary");
		expect(missing()).toBe("Pick a friend to share with.");
		expect(view.getButton("Share").disabled).toBe(true);
		await act(async () => radio("anna")?.click());
		expect(missing()).toBe("Confirm that you may share this list.");
		expect(view.getButton("Share with Anna").disabled).toBe(true);
		await act(async () => consent()?.click());
		expect(missing()).toBe("");
		await act(async () => view.getButton("Share with Anna").click());
		expect(state.share.mock.calls[0]?.[0]).toMatchObject({
			recipientId: "anna",
			confirmRights: true,
		});
	});

	it("asks for no rights once they were confirmed", async () => {
		state.shares = { data: { sent: [], received: [], rightsConfirmed: true }, isPending: false };
		view = await show();
		expect(consent()).toBeNull();
		await act(async () => radio("anna")?.click());
		expect(missing()).toBe("");
		expect(view.getButton("Share with Anna").disabled).toBe(false);
	});

	it("keeps its height when the storage read ends: the hint line takes the note's place (LESE-391)", async () => {
		const slots = [{ kind: "book", row: { book: { id: "b1", title: "Guards! Guards!" } } }];
		const sheet = () => (
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="City Watch"
				slots={slots as never}
			/>
		);
		state.needsRead = true;
		state.fingerprints = { kind: "running", percent: 40, done: 0, count: 1 };
		view = await render(sheet());
		const shape = () => view.container.querySelector('[data-testid="share-collection-read-shape"]');
		const cell = shape()?.parentElement;
		expect(cell?.className).toContain("*:row-start-1");
		expect(shape()?.className).toContain("invisible");
		const shown = () => [...(cell?.children ?? [])].filter((child) => child !== shape());
		expect(shown().map((child) => child.getAttribute("data-testid"))).toEqual([
			"storage-fingerprint-running",
		]);
		expect(missing()).toBeUndefined();
		expect(view.getButton("Share").disabled).toBe(true);

		state.needsRead = false;
		state.fingerprints = { kind: "ready" };
		await view.rerender(sheet());
		expect(shape()?.parentElement).toBe(cell);
		expect(shape()?.textContent).toContain("Reading the file from your storage once");
		expect(shown().map((child) => child.getAttribute("data-testid"))).toEqual([
			"share-collection-missing",
		]);
		expect(cell?.querySelector('[data-testid="share-collection-missing"]')?.textContent).toBe(
			"Pick a friend to share with.",
		);
	});

	it("holds a failed read's Retry in its hidden shape, so the sheet keeps its height when the read fails (LESE-395)", async () => {
		const slots = [
			{ kind: "book", row: { book: { id: "b1", title: "Men at Arms" } } },
			{ kind: "book", row: { book: { id: "b2", title: "Guards! Guards!" } } },
		];
		const sheet = () => (
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="City Watch"
				slots={slots as never}
			/>
		);
		state.needsRead = true;
		state.fingerprints = { kind: "running", percent: 40, done: 0, count: 2 };
		view = await render(sheet());
		const shape = () => view.container.querySelector('[data-testid="share-collection-read-shape"]');
		expect(shape()?.className).toContain("*:row-start-1");
		const failedShape = shape()?.querySelector('[data-testid="storage-fingerprint-failed"]');
		expect(failedShape?.textContent).toContain('Couldn\'t read "Guards! Guards!".');
		expect(failedShape?.querySelector("button")?.textContent).toBe("Retry");

		state.fingerprints = { kind: "failed", code: "SOURCE_UNREACHABLE", bookId: "b1" };
		await view.rerender(sheet());
		const cell = shape()?.parentElement;
		const shown = [...(cell?.children ?? [])].filter((child) => child !== shape());
		expect(shown.map((child) => child.getAttribute("data-testid"))).toEqual([
			"storage-fingerprint-failed",
		]);
		expect(shape()?.querySelector('[data-testid="storage-fingerprint-running"]')).not.toBeNull();
		expect(shape()?.textContent).toContain(fingerprintFailureText(LONGEST_FINGERPRINT_FAILURE));
		expect(fingerprintFailureText(LONGEST_FINGERPRINT_FAILURE).length).toBeGreaterThanOrEqual(
			fingerprintFailureText("SOURCE_UNREACHABLE").length,
		);

		state.needsRead = false;
		state.fingerprints = { kind: "ready" };
		await view.rerender(sheet());
		expect(shape()?.textContent).toContain('Couldn\'t read "Guards! Guards!".');
	});

	describe("where the books are in storage", () => {
		const storageSwitch = () =>
			view.container.querySelector<HTMLButtonElement>("#share-collection-storage-switch");
		const shareWithAnna = async () => {
			await act(async () => radio("anna")?.click());
			await act(async () => view.getButton("Share with Anna").click());
		};

		it("offers no switch when no book is in her own storage", async () => {
			view = await show();
			expect(storageSwitch()).toBeNull();
		});

		it("sends no place unless she switches it on, and then says friends see the paths", async () => {
			state.hasPlaces = true;
			state.shares = { data: { sent: [], received: [], rightsConfirmed: true }, isPending: false };
			view = await show();
			expect(storageSwitch()?.getAttribute("aria-checked")).toBe("false");
			const row = view.container.querySelector('[data-testid="share-collection-storage"]');
			expect(row?.textContent).toContain("Include where books are in your storage");
			expect(row?.textContent).toContain("file path");
			expect(row?.textContent).toContain("never your keys");
			await shareWithAnna();
			expect(state.share.mock.calls[0]?.[0].entries[0]).not.toHaveProperty("storage");
		});

		it("sends each book's place once switched on", async () => {
			state.hasPlaces = true;
			state.shares = { data: { sent: [], received: [], rightsConfirmed: true }, isPending: false };
			view = await show();
			await act(async () => storageSwitch()?.click());
			expect(storageSwitch()?.getAttribute("aria-checked")).toBe("true");
			expect([...(state.storageFrom ?? [])]).toEqual(["a1b2c3d4"]);
			await shareWithAnna();
			expect(state.share.mock.calls[0]?.[0].entries[0].storage).toEqual({
				connectorId: "a1b2c3d4",
				path: "watch/guards.cbz",
			});
		});
	});
});
