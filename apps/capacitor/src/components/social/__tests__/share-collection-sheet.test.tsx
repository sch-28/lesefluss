import { Capacitor } from "@capacitor/core";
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
	prioritise: vi.fn(async (_ids: readonly string[], _options?: { retry?: boolean }) => {}),
	givenUp: new Map<string, string>(),
	down: new Set<string>(),
}));

vi.mock("@/components/connectors/storage-fingerprint-note", () => ({
	needsStorageFingerprint: () => state.needsRead,
}));
vi.mock("@/services/connectors/storage-fingerprint-queue", () => ({
	FINAL_FINGERPRINT_CODES: new Set([
		"IMPORT_TOO_LARGE",
		"FINGERPRINT_OTHER_FILE",
		"SOURCE_NO_RANGES",
		"SOURCE_NOT_FOUND",
	]),
	prioritiseFingerprints: state.prioritise,
	fingerprintConnectionsDown: () => state.down,
	fingerprintsGivenUp: async (ids: readonly string[]) =>
		ids.flatMap((bookId) => {
			const code = state.givenUp.get(bookId);
			return code ? [{ bookId, code }] : [];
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
				{ id: "a1b2c3d4", label: "Home NAS", sharedBy: null, connectedHere: true },
				{ id: "99887766", label: "Anna's Drive", sharedBy: "someone", connectedHere: true },
				{ id: "55443322", label: "Office", sharedBy: null, connectedHere: false },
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
		state.prioritise.mockClear();
		state.givenUp = new Map();
		state.down = new Set();
	});
	afterEach(() => view?.unmount());

	it("picks a friend with the app's radio, and the rows around it stay as they are", async () => {
		view = await show();
		expect(view.container.querySelector('input[type="radio"]')).toBeNull();
		expect(radio("anna")?.getAttribute("aria-checked")).toBe("false");
		const rowsBefore = view.container.querySelectorAll("label, p").length;
		const what = view.container.querySelector('[data-testid="share-collection-what"]')?.textContent;
		await act(async () => radio("ben")?.click());
		expect(radio("ben")?.getAttribute("aria-checked")).toBe("true");
		expect(view.container.querySelectorAll("label, p").length).toBe(rowsBefore);
		expect(view.container.querySelector('[data-testid="share-collection-what"]')?.textContent).toBe(
			what,
		);
		const together = view.container.querySelector<HTMLInputElement>(
			'[data-testid="share-collection-together"] input',
		);
		expect(together?.disabled).toBe(true);
		expect(together?.className).toContain("accent-primary");
	});

	it("reserves no hidden row: Stop sharing shows beside Cancel only for a friend who has the list, and asks first (LESE-428)", async () => {
		view = await show();
		expect(stopButton()).toBeUndefined();
		expect(view.container.querySelector(".invisible")).toBeNull();
		expect(
			view.container.querySelector('[data-testid="share-collection-missing"]')?.className,
		).toBe("sr-only");
		await act(async () => radio("anna")?.click());
		expect(stopButton()).toBeUndefined();
		await act(async () => radio("ben")?.click());
		const cancel = view.getButton("Cancel");
		expect(cancel.nextElementSibling).toBe(stopButton());
		expect(stopButton()?.textContent).toBe("Stop sharing");
		// "Stopping…" takes the same width, so the footer buttons stay put while it runs.
		expect(
			stopButton()?.querySelector('[data-slot="busy-label"]')?.getAttribute("data-reserve"),
		).toBe("Stopping…");
		// Beside Stop sharing the phone label drops the name, so it does not truncate.
		const update = view.getButton("Send update to Ben");
		expect(update.querySelector(".max-md\\:hidden")?.textContent).toBe(" to Ben");
		await act(async () => stopButton()?.click());
		expect(document.body.textContent).toContain("Stop sharing with Ben?");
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

	it("shares books not read from storage yet at once, says they link up later, and reads them first (LESE-418)", async () => {
		state.shares = { data: { sent: [], received: [], rightsConfirmed: true }, isPending: false };
		state.share.mockImplementation((_body, { onSuccess }) => onSuccess());
		state.needsRead = true;
		const slots = [
			{ kind: "book", row: { book: { id: "b1", title: "Men at Arms" } } },
			{ kind: "book", row: { book: { id: "b2", title: "Guards! Guards!" } } },
		];
		view = await render(
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="City Watch"
				slots={slots as never}
			/>,
		);
		expect(
			view.container.querySelector('[data-testid="share-collection-later"]')?.textContent,
		).toBe(
			"2 books from your storage link up for your friend a little later, once this device has read them.",
		);
		expect(view.container.querySelector('[role="progressbar"]')).toBeNull();
		await act(async () => radio("anna")?.click());
		expect(view.getButton("Share with Anna").disabled).toBe(false);
		await act(async () => view.getButton("Share with Anna").click());
		expect(state.share).toHaveBeenCalledTimes(1);
		// Reads them first, but a book the queue gave up on stays given up.
		expect(state.prioritise).toHaveBeenCalledWith(["b1", "b2"], { retry: false });
	});

	describe("storage books the device has not read", () => {
		const book = (id: string, title: string, connectorId = "a1b2c3d4") => ({
			kind: "book",
			row: { book: { id, title, sourceConnectorId: connectorId } },
		});
		const text = (id: string) =>
			view?.container.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
		const showWith = async (slots: unknown[]) => {
			state.shares = { data: { sent: [], received: [], rightsConfirmed: true }, isPending: false };
			state.needsRead = true;
			view = await render(
				<ShareCollectionSheet
					isOpen
					onClose={() => {}}
					collectionId="c1"
					collectionName="City Watch"
					slots={slots as never}
				/>,
			);
			await act(async () => {});
		};

		it("names the books given up on with why, and offers Retry only where another try can help (LESE-420)", async () => {
			state.givenUp = new Map([
				["b2", "IMPORT_TOO_LARGE"],
				["b3", "IMPORT_TOO_LARGE"],
				["b4", "IMPORT_TOO_LARGE"],
				["b5", "SOURCE_NOT_FOUND"],
			]);
			await showWith([
				book("b1", "Men at Arms"),
				book("b2", "Big One"),
				book("b3", "Big Two"),
				book("b4", "Big Three"),
				book("b5", "Gone"),
			]);
			expect(text("share-collection-later")).toBe(
				"One book from your storage links up for your friend a little later, once this device has read it.",
			);
			const unread = text("share-collection-unread");
			expect(unread).toContain(
				'"Big One", "Big Two" and 1 more: too large to read from your storage.',
			);
			expect(unread).toContain('"Gone": no longer at its place in your storage.');
			expect(
				view.container.querySelector('[data-testid="share-collection-unread"] button'),
			).toBeNull();
		});

		it("reads a book again on Retry and says so (LESE-420)", async () => {
			state.givenUp = new Map([
				["b1", "SOURCE_READ_FAILED"],
				["b2", "IMPORT_TOO_LARGE"],
			]);
			await showWith([book("b1", "Men at Arms"), book("b2", "Big One")]);
			expect(text("share-collection-unread")).toContain(
				'"Men at Arms": reading it from your storage failed.',
			);
			await act(async () => view.getButton("Retry").click());
			expect(state.prioritise).toHaveBeenCalledWith(["b1"]);
			const unread = text("share-collection-unread");
			expect(unread).toContain("Reading one book again…");
			expect(unread).toContain('"Big One": too large');
			expect(unread).not.toContain("Men at Arms");
		});

		it("says which books wait on a connection this device can't reach or isn't connected to (LESE-420)", async () => {
			state.down = new Set(["a1b2c3d4"]);
			await showWith([
				book("b1", "Men at Arms"),
				book("b2", "Feet of Clay"),
				book("b3", "Jingo", "55443322"),
			]);
			expect(text("share-collection-later")).toBeNull();
			const waiting = [
				...view.container.querySelectorAll('[data-testid="share-collection-waiting"]'),
			].map((p) => p.textContent);
			expect(waiting).toEqual([
				'2 books from "Home NAS" link up for your friend once this device can reach "Home NAS" again.',
				'One book from "Office" links up for your friend once a device connected to "Office" has read it. Not connected here.',
			]);
		});
		it("says native devices read the books on Wi-Fi (LESE-423)", async () => {
			const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
			try {
				await showWith([book("b1", "Men at Arms"), book("b2", "Feet of Clay")]);
				expect(text("share-collection-later")).toBe(
					"2 books from your storage link up for your friend a little later, once this device has read them on Wi-Fi.",
				);
				view.unmount();
				await showWith([book("b1", "Men at Arms")]);
				expect(text("share-collection-later")).toBe(
					"One book from your storage links up for your friend a little later, once this device has read it on Wi-Fi.",
				);
			} finally {
				native.mockRestore();
			}
		});
	});

	it("says nothing about later when every book has its fingerprint", async () => {
		view = await show();
		expect(view.container.querySelector('[data-testid="share-collection-later"]')).toBeNull();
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
			expect([...(state.storageFrom ?? [])]).toEqual(["a1b2c3d4", "55443322"]);
			await shareWithAnna();
			expect(state.share.mock.calls[0]?.[0].entries[0].storage).toEqual({
				connectorId: "a1b2c3d4",
				path: "watch/guards.cbz",
			});
		});
	});
});
