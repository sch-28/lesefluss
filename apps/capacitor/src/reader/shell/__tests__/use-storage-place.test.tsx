import { afterEach, describe, expect, it, vi } from "vitest";
import { bookKeys } from "@/services/db/hooks/query-keys";
import { makeBook } from "@/test/book-fixture";
import { flush, type Rendered, render } from "@/test/render";
import type { StorageFileState } from "../use-storage-place";

type Row = {
	id: string;
	label: string;
	connectedHere: boolean;
	sharedBy?: string;
	sharedByConnectorId?: string;
};
const storage = vi.hoisted(() => ({
	connections: [] as Row[],
	fileMissing: vi.fn(async () => false),
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: storage.connections }) },
}));
vi.mock("@/services/connectors/streamed-book", async (importOriginal) => ({
	...(await importOriginal<object>()),
	isStorageFileMissing: storage.fileMissing,
}));

const { useStoragePlace } = await import("../use-storage-place");

const copy = makeBook({
	id: "atlas-copy",
	positionUnit: "page",
	isCopy: true,
	copyConnectorId: "owen-c1",
	copyPath: "comics/atlas.cbz",
	copyOwnerId: "owen",
	copyConnectorLabel: "Owen's comics",
});
const shared: Row = {
	id: "row-9",
	label: "Owen's comics",
	connectedHere: true,
	sharedBy: "owen",
	sharedByConnectorId: "owen-c1",
};

let rendered: Rendered | undefined;

async function stateOf(book: typeof copy): Promise<StorageFileState> {
	let state: StorageFileState | undefined;
	function Probe() {
		state = useStoragePlace(book, null);
		return null;
	}
	rendered = await render(<Probe />);
	for (let i = 0; i < 5; i++) await flush();
	if (!state) throw new Error("not rendered");
	return state;
}

afterEach(() => {
	storage.connections = [];
	vi.clearAllMocks();
});

describe("where a copy's pages come from, and why not (LESE-368.7)", () => {
	it("gives the place once its file is found there", async () => {
		storage.connections = [shared];
		expect((await stateOf(copy)).place).toEqual({ connectorId: "row-9", path: "comics/atlas.cbz" });
	});

	it("does not look again when a sync pull refreshes the books", async () => {
		storage.connections = [shared];
		await stateOf(copy);
		await rendered?.queryClient.invalidateQueries({ queryKey: bookKeys.all });
		await flush();
		expect(storage.fileMissing).toHaveBeenCalledTimes(1);
	});

	it("needs access on someone else's connection or a bare id; a withheld place is no longer shared", async () => {
		for (const row of [
			{ ...shared, sharedBy: "mallory" },
			{ id: "owen-c1", label: "x", connectedHere: true },
		]) {
			storage.connections = [row];
			expect(await stateOf(copy)).toMatchObject({
				place: null,
				away: { notConnected: null, copyPlace: "needs-access" },
			});
		}
		storage.connections = [shared];
		const withheld = { ...copy, copyConnectorId: null, copyPath: null, copyPlaceWithheld: true };
		expect((await stateOf(withheld)).away).toEqual({
			notConnected: null,
			copyPlace: "no-longer-shared",
		});
		expect(storage.fileMissing).not.toHaveBeenCalled();
	});

	it("says the file is missing, not that she needs access, when it is not at its place", async () => {
		storage.connections = [shared];
		storage.fileMissing.mockResolvedValueOnce(true);
		expect(await stateOf(copy)).toMatchObject({
			place: null,
			away: { notConnected: null, copyPlace: "file-missing" },
		});
	});

	it("says the file is missing at a path outside the folder, without looking", async () => {
		storage.connections = [shared];
		expect((await stateOf({ ...copy, copyPath: "../secret.cbz" })).away).toEqual({
			notConnected: null,
			copyPlace: "file-missing",
		});
		expect(storage.fileMissing).not.toHaveBeenCalled();
	});

	it("streams once the connection is saved, without another step (LESE-368.8)", async () => {
		let state: StorageFileState | undefined;
		function Probe() {
			state = useStoragePlace(copy, null);
			return null;
		}
		rendered = await render(<Probe />);
		await flush();
		expect(state?.away).toEqual({ notConnected: null, copyPlace: "needs-access" });
		storage.connections = [shared];
		await rendered.rerender(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		expect(state?.place).toEqual({ connectorId: "row-9", path: "comics/atlas.cbz" });
	});

	it("looks for the file again on recheck, and says it is missing once it is gone (LESE-368.8)", async () => {
		storage.connections = [shared];
		let state: StorageFileState | undefined;
		function Probe() {
			state = useStoragePlace(copy, null);
			return null;
		}
		rendered = await render(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		expect(state?.place).not.toBeNull();
		storage.fileMissing.mockResolvedValueOnce(true);
		state?.recheck();
		for (let i = 0; i < 5; i++) await flush();
		expect(storage.fileMissing).toHaveBeenCalledTimes(2);
		expect(state?.away).toEqual({ notConnected: null, copyPlace: "file-missing" });
	});

	it("goes back to Needs access once the received connection is removed, and reads again once it is back (LESE-378)", async () => {
		storage.connections = [shared];
		let state: StorageFileState | undefined;
		function Probe() {
			state = useStoragePlace(copy, null);
			return null;
		}
		rendered = await render(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		expect(state?.place).toEqual({ connectorId: "row-9", path: "comics/atlas.cbz" });
		storage.connections = [];
		await rendered.rerender(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		expect(state).toMatchObject({
			place: null,
			away: { notConnected: null, copyPlace: "needs-access" },
		});
		storage.connections = [shared];
		await rendered.rerender(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		expect(state?.place).toEqual({ connectorId: "row-9", path: "comics/atlas.cbz" });
		state?.recheck();
		for (let i = 0; i < 5; i++) await flush();
		expect(storage.fileMissing).toHaveBeenCalledTimes(2);
	});

	it("names the shared connection when it is not set up here", async () => {
		storage.connections = [{ ...shared, connectedHere: false }];
		expect((await stateOf(copy)).away).toEqual({ notConnected: { label: "Owen's comics" } });
	});
});
