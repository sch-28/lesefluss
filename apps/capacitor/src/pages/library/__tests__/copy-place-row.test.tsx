import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { flush, type Rendered, render } from "@/test/render";

const state = vi.hoisted(() => ({
	connections: undefined as object[] | undefined,
	fileMissing: vi.fn(async () => true),
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: state.connections }) },
}));
vi.mock("@/services/social/friends", () => ({
	useRelationships: () => ({ data: { friends: [{ userId: "owen", name: "Owen", handle: "o" }] } }),
}));
vi.mock("@/services/connectors/streamed-book", async (importOriginal) => ({
	...(await importOriginal<object>()),
	isStorageFileMissing: state.fileMissing,
}));
vi.mock("@/components/connectors/pair-dialog", () => ({ PairDialog: () => null }));

const { CopyPlaceRow } = await import("../copy-place-row");

const copy = makeBook({
	id: "atlas-copy",
	positionUnit: "page",
	isCopy: true,
	copyConnectorId: "owen-c1",
	copyPath: "comics/atlas.cbz",
	copyOwnerId: "owen",
	copyConnectorLabel: "Owen's comics",
});
const shared = {
	id: "row-9",
	label: "Owen's comics",
	connectedHere: true,
	sharedBy: "owen",
	sharedByConnectorId: "owen-c1",
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.connections = undefined;
});

async function shown(book = copy) {
	view = await render(<CopyPlaceRow book={book} />);
	for (let i = 0; i < 5; i++) await flush();
	return view;
}

describe("a copy's File location row (LESE-368.8)", () => {
	it("holds its height while the connections load", async () => {
		const v = await shown();
		expect(v.container.querySelector('[data-testid="reserved-card"]')).not.toBeNull();
	});

	it("holds no height while it looks for the file of a reachable copy, so a readable one doesn't make the page jump", async () => {
		state.connections = [shared];
		state.fileMissing.mockReturnValueOnce(new Promise(() => {}));
		const v = await shown();
		expect(v.container.innerHTML).toBe("");
	});

	it("says Needs access with Get access, and no folder or move actions", async () => {
		state.connections = [];
		const v = await shown();
		expect(v.text()).toContain("File location");
		expect(v.text()).toContain("Needs access to Owen's comics");
		expect(v.text()).toContain("Shared by Owen");
		expect(v.queryButton("Get access")).not.toBeNull();
		expect(v.container.querySelector('[role="radiogroup"]')).toBeNull();
	});

	it("says File not found once the reachable place has no file, without Get access", async () => {
		state.connections = [shared];
		const v = await shown();
		expect(v.text()).toContain("File not found in Owen's comics");
		expect(v.text()).toContain("Owen may have moved or removed it.");
		expect(v.queryButton("Get access")).toBeNull();
	});

	it("shows nothing for a copy that reads from its place, one kept here, or an own book", async () => {
		state.connections = [shared];
		state.fileMissing.mockResolvedValueOnce(false);
		expect((await shown()).container.innerHTML).toBe("");
		view?.unmount();
		expect((await shown({ ...copy, filePath: "originals/a.cbz" })).container.innerHTML).toBe("");
		view?.unmount();
		const own = makeBook({ positionUnit: "page", sourceConnectorId: "c1", sourcePath: "a.cbz" });
		expect((await shown(own)).container.innerHTML).toBe("");
	});
});
