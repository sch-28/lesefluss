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

const { ConnectionRow } = await import("../connection-row");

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
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	store.readBack = true;
});

describe("ConnectionRow (LESE-365)", () => {
	it("edits a connection set up here", async () => {
		const on = handlers();
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...on} />);
		expect(view.queryButton("Set up")).toBeNull();
		await click(view.getButton("Edit Shelf"));
		expect(on.onEdit).toHaveBeenCalledOnce();
	});

	it("sets up a connection that is not here instead of editing it", async () => {
		const on = handlers();
		view = await render(<ConnectionRow connection={connection("Attic", false)} {...on} />);
		expect(view.queryButton("Edit Attic")).toBeNull();
		await click(view.getButton("Set up"));
		expect(on.onSetUp).toHaveBeenCalledOnce();
	});

	it("offers no edit where the keys are never read back, so an edit can't save them empty", async () => {
		store.readBack = false;
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...handlers()} />);
		expect(view.queryButton("Edit Shelf")).toBeNull();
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
		expect(view.queryButton("Share Comics with someone")).toBeNull();
	});

	it("shares her own connection set up here", async () => {
		const onShare = vi.fn();
		view = await render(
			<ConnectionRow connection={connection("Shelf", true)} {...handlers()} onShare={onShare} />,
		);
		await click(view.getButton("Share Shelf with someone"));
		expect(onShare).toHaveBeenCalledOnce();
		view.unmount();
		view = await render(
			<ConnectionRow connection={connection("Attic", false)} {...handlers()} onShare={onShare} />,
		);
		expect(view.queryButton("Share Attic with someone")).toBeNull();
		view.unmount();
		// No onShare is how a server without connector sharing hides it.
		view = await render(<ConnectionRow connection={connection("Shelf", true)} {...handlers()} />);
		expect(view.queryButton("Share Shelf with someone")).toBeNull();
	});
});
