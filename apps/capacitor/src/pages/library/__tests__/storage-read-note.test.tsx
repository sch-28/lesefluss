import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { click, type Rendered, render } from "@/test/render";

type Row = {
	id: string;
	label: string;
	connectedHere: boolean;
	sharedBy?: string | null;
	sharedByName?: string | null;
};
const state = vi.hoisted(() => ({
	connections: [] as Row[],
	serverShares: true,
	pairStarts: [] as unknown[],
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: state.connections }) },
}));
vi.mock("@/services/db/hooks/use-server-shares-connectors", () => ({
	useServerSharesConnectors: () => state.serverShares,
}));
vi.mock("@/components/connectors/pair-dialog", () => ({
	PairDialog: ({ start }: { start: unknown }) => {
		if (start) state.pairStarts.push(start);
		return null;
	},
}));

const { StorageReadNote, isReadFromStorage } = await import("../storage-read-note");
const { needsStorageFingerprint } = await import(
	"@/components/connectors/storage-fingerprint-note"
);

const atlas = makeBook({
	id: "atlas",
	positionUnit: "page",
	sourceConnectorId: "c1",
	sourcePath: "comics/atlas.cbz",
	sourceSha256: "a".repeat(64),
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.connections = [];
	state.serverShares = true;
	state.pairStarts = [];
});

describe("the buddy-read start sheet on a storage book (LESE-368.8)", () => {
	it("tells the host friends read it from her connection, and Share opens Share with someone preselected", async () => {
		state.connections = [{ id: "c1", label: "Comics", connectedHere: true, sharedBy: null }];
		view = await render(<StorageReadNote book={atlas} />);
		expect(view.text()).toContain("Friends read it from Comics.");
		expect(view.text()).toContain("Friends without access need you to share Comics with them.");
		await click(view.getButton("Share Comics"));
		expect(state.pairStarts.at(-1)).toEqual({ mode: "share", preselect: "c1" });
	});

	it("names the original sharer for a received connection, with no share button", async () => {
		state.connections = [
			{ id: "c1", label: "Comics", connectedHere: true, sharedBy: "owen", sharedByName: "Owen" },
		];
		view = await render(<StorageReadNote book={atlas} />);
		expect(view.text()).toContain("Friends need Owen to share Comics with them.");
		expect(view.queryButton(/^Share/)).toBeNull();
	});

	it("offers no share button where the connection can't be shared from", async () => {
		state.connections = [{ id: "c1", label: "Comics", connectedHere: false, sharedBy: null }];
		view = await render(<StorageReadNote book={atlas} />);
		expect(view.text()).toContain("need you to share Comics");
		expect(view.queryButton(/^Share/)).toBeNull();
		view.unmount();
		state.connections = [{ id: "c1", label: "Comics", connectedHere: true, sharedBy: null }];
		state.serverShares = false;
		view = await render(<StorageReadNote book={atlas} />);
		expect(view.queryButton(/^Share/)).toBeNull();
	});

	it("keeps the book's own note when its connection is no longer here", async () => {
		view = await render(<StorageReadNote book={atlas} fallback="Friends get a copy." />);
		expect(view.text()).toBe("Friends get a copy.");
	});

	it("reads the file's fingerprint only for an own storage book without one (LESE-389)", () => {
		expect(needsStorageFingerprint({ ...atlas, sourceSha256: null })).toBe(true);
		expect(needsStorageFingerprint({ ...atlas, sourceSha256: null, isCopy: true })).toBe(false);
		expect(needsStorageFingerprint(atlas)).toBe(false);
		const pageBook = makeBook({ positionUnit: "page" });
		expect(needsStorageFingerprint(pageBook)).toBe(false);
		expect(isReadFromStorage(pageBook)).toBe(false);
		expect(isReadFromStorage({ ...atlas, isCopy: true })).toBe(false);
	});
});
