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
});
