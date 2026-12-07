// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
	storageSourceFor: vi.fn(),
	importRemoteFiles: vi.fn(),
	getSharedCopyGaps: vi.fn(),
	applyEntryLinks: vi.fn(),
}));

vi.mock("../../connectors/storage-import", () => ({
	storageSourceFor: io.storageSourceFor,
	importRemoteFiles: io.importRemoteFiles,
}));
vi.mock("../../db/queries/shared-collection-copy", () => ({
	getSharedCopyGaps: io.getSharedCopyGaps,
}));
vi.mock("../../db/queries/collection-entries", () => ({ applyEntryLinks: io.applyEntryLinks }));

const { addSharedEntryFromStorage, sharedEntryPlaceOf, storagePlacesOfEntries } = await import(
	"../shared-list-storage"
);

const ANNA = "user-anna";
const ANNAS_ID = "a1b2c3d4";
const PATH = "comics/Fellowship.cbz";

const row = (over: Partial<Parameters<typeof sharedEntryPlaceOf>[2][number]> = {}) => ({
	id: "0f0f0f0f",
	label: "Anna's comics",
	kind: "s3" as const,
	connectedHere: true,
	sharedBy: ANNA,
	sharedByConnectorId: ANNAS_ID,
	...over,
});

describe("storagePlacesOfEntries", () => {
	it("names the place at the entry's position when the list's title is there", () => {
		const snapshot = {
			entries: [
				{ title: "One", number: 1, matchKey: null, storage: { connectorId: ANNAS_ID, path: PATH } },
				{ title: "Two", number: 2, matchKey: null, storage: { connectorId: ANNAS_ID, path: "b" } },
				{ title: "Three", number: 3, matchKey: null },
			],
		};
		const places = storagePlacesOfEntries(snapshot, [
			{ id: "e1", title: "One", position: 0 },
			{ id: "e2", title: "Moved", position: 1 },
			{ id: "e3", title: "Three", position: 2 },
			{ id: "e4", title: "Loose", position: null },
		]);
		expect([...places]).toEqual([["e1", { connectorId: ANNAS_ID, path: PATH }]]);
	});
});

describe("sharedEntryPlaceOf", () => {
	const place = { connectorId: ANNAS_ID, path: PATH };

	it("offers Add from the connection the list's sender shared with her", () => {
		expect(sharedEntryPlaceOf(place, ANNA, [row()])).toEqual({
			kind: "add",
			connectionId: "0f0f0f0f",
			label: "Anna's comics",
			path: PATH,
		});
	});

	it("needs access when only another sharer's connection has the sender's id, or her own row has that id", () => {
		const others = [
			row({ sharedBy: "user-ben" }),
			row({ id: ANNAS_ID, sharedBy: null, sharedByConnectorId: null }),
		];
		expect(sharedEntryPlaceOf(place, ANNA, others)).toEqual({ kind: "needs-access" });
		expect(sharedEntryPlaceOf(place, ANNA, [])).toEqual({ kind: "needs-access" });
	});

	it("says the connection is not set up here, or the path leaves it", () => {
		expect(sharedEntryPlaceOf(place, ANNA, [row({ connectedHere: false })])).toEqual({
			kind: "not-here",
			label: "Anna's comics",
		});
		expect(sharedEntryPlaceOf({ connectorId: ANNAS_ID, path: "a/../../b" }, ANNA, [row()])).toEqual(
			{ kind: "file-missing", label: "Anna's comics" },
		);
	});
});

describe("addSharedEntryFromStorage", () => {
	const fileAt = vi.fn((sourcePath: string, name: string) => ({
		kind: "file",
		key: sourcePath,
		name,
		size: null,
		sourcePath,
		href: sourcePath,
	}));
	const entry = { id: "e1", title: "Fellowship", seriesIndex: 1, position: 0 };
	const add = () =>
		addSharedEntryFromStorage({
			copyCollectionId: "copy",
			entry,
			connectionId: "0f0f0f0f",
			path: PATH,
			describeError: () => "Couldn't add it.",
		});

	beforeEach(() => {
		for (const fn of Object.values(io)) fn.mockReset();
		fileAt.mockClear();
		io.storageSourceFor.mockResolvedValue({ connectorId: "0f0f0f0f", kind: "s3", fileAt });
		io.importRemoteFiles.mockResolvedValue({ failures: [], bookIds: ["book-1"] });
		io.getSharedCopyGaps.mockResolvedValue({ entries: [], memberIds: [] });
	});

	it("streams the file in as her own book and puts it at the entry's place", async () => {
		await expect(add()).resolves.toBe("book-1");
		expect(io.storageSourceFor).toHaveBeenCalledWith("0f0f0f0f");
		expect(fileAt).toHaveBeenCalledWith(PATH, "Fellowship.cbz");
		expect(io.importRemoteFiles.mock.calls[0]?.[0]).toMatchObject({ mode: "stream" });
		expect(io.applyEntryLinks).toHaveBeenCalledWith([
			{
				entryId: "e1",
				collectionId: "copy",
				bookId: "book-1",
				join: true,
				seriesIndex: 1,
				position: 0,
			},
		]);
	});

	it("leaves the place a gap when the book is in the list already", async () => {
		io.getSharedCopyGaps.mockResolvedValue({ entries: [], memberIds: ["book-1"] });
		await expect(add()).resolves.toBe("book-1");
		expect(io.applyEntryLinks).not.toHaveBeenCalled();
	});

	it("fails with the import's reason and links nothing", async () => {
		io.importRemoteFiles.mockResolvedValue({
			failures: [{ reason: "Not found in storage." }],
			bookIds: [],
		});
		await expect(add()).rejects.toThrow("Not found in storage.");
		expect(io.applyEntryLinks).not.toHaveBeenCalled();
	});

	it("reads nothing when the connection refuses the path", async () => {
		fileAt.mockReturnValueOnce(null as never);
		await expect(add()).rejects.toThrow("SOURCE_NOT_FOUND");
		expect(io.importRemoteFiles).not.toHaveBeenCalled();
	});
});
