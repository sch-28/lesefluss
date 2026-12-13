import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { click, type Rendered, render } from "@/test/render";

const store = vi.hoisted(() => ({ readBack: true }));
vi.mock("@/services/connectors/secure-store", () => ({
	KEYS_STAY_IN_TAB: false,
	SECURE_STORE_AVAILABLE: true,
	get KEYS_READ_BACK() {
		return store.readBack;
	},
}));

vi.mock("@/components/action-sheet", () => ({
	ActionSheet: ({
		open,
		items,
	}: {
		open: boolean;
		items: { label: string; onSelect: () => void; destructive?: boolean }[];
	}): React.ReactNode =>
		open ? (
			<div data-testid="row-menu">
				{items.map((i) => (
					<button key={i.label} type="button" data-destructive={i.destructive} onClick={i.onSelect}>
						{i.label}
					</button>
				))}
			</div>
		) : null,
}));

const { ConnectionRow } = await import("../connection-row");

const menuLabels = (v: Rendered) =>
	[...v.container.querySelectorAll('[data-testid="row-menu"] button')].map((b) => b.textContent);

const connection = (label: string, connectedHere: boolean): Connection => ({
	id: label,
	kind: "s3",
	label,
	displayHost: "s3.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	connectedHere,
	keysRemembered: false,
});

const handlers = () => ({
	onSetUp: vi.fn(),
	onEdit: vi.fn(),
	onFromDevice: vi.fn(),
	onRemove: vi.fn(),
	onForget: vi.fn(),
	onTestStoring: vi.fn(),
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	store.readBack = true;
	localStorage.clear();
});

describe("ConnectionRow (LESE-365, LESE-376)", () => {
	it("edits a connection set up here from its menu", async () => {
		const on = handlers();
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...on} />);
		expect(view.queryButton("Set up")).toBeNull();
		await click(view.getButton("More for Shelf"));
		expect(menuLabels(view)).toEqual(["Edit", "Test storing books", "Remove"]);
		await click(view.getButton("Edit"));
		expect(on.onEdit).toHaveBeenCalledOnce();
	});

	it("sets up a connection that is not here and removes it without a one-item menu", async () => {
		const on = handlers();
		view = await render(<ConnectionRow connection={connection("Attic", false)} {...on} />);
		expect(view.queryButton("More for Attic")).toBeNull();
		await click(view.getButton("Set up"));
		expect(on.onSetUp).toHaveBeenCalledOnce();
		await click(view.getButton("Remove Attic"));
		expect(on.onRemove).toHaveBeenCalledOnce();
	});

	it("offers no edit where the keys are never read back, so an edit can't save them empty", async () => {
		store.readBack = false;
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...handlers()} />);
		await click(view.getButton("More for Shelf"));
		expect(menuLabels(view)).toEqual(["Test storing books", "Remove"]);
	});

	it("names who shared a received connection and offers no Share on it (LESE-368)", async () => {
		const onShare = vi.fn();
		const received = {
			...connection("Comics", true),
			sharedBy: "user-jan",
			sharedByConnectorId: "a1b2c3d4e5f60001",
			sharedByName: "Jan",
		};
		view = await render(<ConnectionRow connection={received} {...handlers()} onShare={onShare} />);
		expect(view.container.textContent).toContain("Shared by Jan · S3");
		await click(view.getButton("More for Comics"));
		expect(menuLabels(view)).toEqual(["Edit", "Remove"]);
	});

	it("shares her own connection set up here from its menu, with no Share icon on the row", async () => {
		const onShare = vi.fn();
		view = await render(
			<ConnectionRow connection={connection("Shelf", true)} {...handlers()} onShare={onShare} />,
		);
		expect(view.queryButton("Share Shelf with someone")).toBeNull();
		await click(view.getButton("More for Shelf"));
		expect(menuLabels(view)).toEqual([
			"Edit",
			"Share with someone",
			"Test storing books",
			"Remove",
		]);
		expect(
			view.container
				.querySelector('[data-testid="row-menu"] button:last-child')
				?.getAttribute("data-destructive"),
		).toBe("true");
		await click(view.getButton("Share with someone"));
		expect(onShare).toHaveBeenCalledOnce();
		view.unmount();
		view = await render(
			<ConnectionRow connection={connection("Attic", false)} {...handlers()} onShare={onShare} />,
		);
		expect(view.queryButton("More for Attic")).toBeNull();
		view.unmount();
		// No onShare is how a server without connector sharing hides it.
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...handlers()} />);
		await click(view.getButton("More for Shelf"));
		expect(menuLabels(view)).toEqual(["Edit", "Test storing books", "Remove"]);
	});

	it("tests storing only on her own S3 connection set up here, and shows what it found (LESE-397.1)", async () => {
		const on = handlers();
		localStorage.setItem("lesefluss:connector-write:Shelf", "store-and-remove");
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...on} />);
		expect(view.container.textContent).toContain("Connected on this device · can store books");
		await click(view.getButton("More for Shelf"));
		await click(view.getButton("Test storing books"));
		expect(on.onTestStoring).toHaveBeenCalledOnce();
		view.unmount();
		const opds = { ...connection("Calibre", true), kind: "opds" as const };
		view = await render(<ConnectionRow connection={opds} {...handlers()} />);
		await click(view.getButton("More for Calibre"));
		expect(menuLabels(view)).toEqual(["Edit", "Remove"]);
		view.unmount();
		localStorage.setItem("lesefluss:connector-write:Comics", "store-and-remove");
		const received = { ...connection("Comics", true), sharedBy: "user-jan", sharedByName: "Jan" };
		view = await render(<ConnectionRow connection={received} {...handlers()} />);
		expect(view.container.textContent).not.toContain("can store");
	});
});
