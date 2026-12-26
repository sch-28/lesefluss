import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { Book } from "../../db/schema";

const state = vi.hoisted(() => ({ book: null as Book | null }));
const write = vi.hoisted(() => ({
	toCloud: vi.fn(async (_book: Book) => {}),
	toConnection: vi.fn(async (_id: string, _c: string, _o: unknown): Promise<unknown> => "moved"),
}));
vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async (id: string) => (state.book ? { ...state.book, id } : null),
}));
vi.mock("../move", () => ({
	moveToConnection: (id: string, c: string, o: unknown) => write.toConnection(id, c, o),
}));
vi.mock("../../sync/original-upload", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/original-upload")>()),
	startOriginalUpload: (book: Book) => write.toCloud(book),
}));

const { effectivePlace, newBooksPlace, placeNewImport, setNewBooksPlace, startFolderIn } =
	await import("../default-place");
const { _resetMovesForTests, cancelMove, moveView, startMove } = await import("../moves");
type PlaceDeps = import("../default-place").PlaceDeps;

const failedAt = (place: unknown, code: string) => ({
	phase: "failed",
	move: { kind: "new-book", place },
	failure: { code },
});

const SHA = "a".repeat(64);
const own = { id: "c1", kind: "s3", sharedBy: null, connectedHere: true };
const toBucket = { kind: "connection", connectionId: "c1", folder: "books/new/" } as const;

function deps(over: Partial<PlaceDeps> = {}) {
	const d = {
		isSignedIn: vi.fn(async () => true),
		isOnline: vi.fn(async () => true),
		listConnections: vi.fn(async () => [own]),
		serverMovesPlaces: vi.fn(async () => true),
		pushSync: vi.fn(async () => {}),
		queueTextOriginal: vi.fn(async (_id: string) => {}),
		...over,
	};
	return d satisfies PlaceDeps;
}

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem("lesefluss:connector-write:c1", "store-and-remove");
	_resetMovesForTests();
	write.toCloud.mockReset().mockResolvedValue(undefined);
	write.toConnection.mockReset().mockResolvedValue("moved");
	state.book = makeBook({
		id: "b1",
		positionUnit: "page",
		fileFormat: "pdf",
		filePath: `originals/${SHA}.pdf`,
		originalFormat: "pdf",
		originalSha256: SHA,
		sourceSha256: SHA,
	});
});

describe("the default place for new books (LESE-397.5)", () => {
	it("starts a connection's folder choice at the New books folder only for that connection (L-6)", () => {
		expect(startFolderIn(toBucket, "c1")).toBe("books/new/");
		expect(startFolderIn(toBucket, "c2")).toBe("");
		expect(startFolderIn({ kind: "device" }, "c1")).toBe("");
	});

	it("is this device until the user picks another, and holds the pick", () => {
		expect(newBooksPlace()).toEqual({ kind: "device" });
		setNewBooksPlace(toBucket);
		expect(newBooksPlace()).toEqual(toBucket);
		setNewBooksPlace({ kind: "device" });
		expect(localStorage.length).toBe(1);
	});

	it("falls back to this device when the connection is gone, read only, shared or not set up here", () => {
		const isSignedIn = true;
		expect(effectivePlace(toBucket, { connections: [own], isSignedIn })).toEqual(toBucket);
		expect(effectivePlace(toBucket, { connections: [], isSignedIn })).toEqual({ kind: "device" });
		expect(
			effectivePlace(toBucket, { connections: [own], isSignedIn, accessOf: () => "read-only" }),
		).toEqual({ kind: "device" });
		expect(
			effectivePlace(toBucket, { connections: [{ ...own, connectedHere: false }], isSignedIn }),
		).toEqual({ kind: "device" });
		expect(
			effectivePlace(toBucket, { connections: [{ ...own, sharedBy: "u2" }], isSignedIn }),
		).toEqual({ kind: "device" });
		expect(effectivePlace({ kind: "cloud" }, { connections: [], isSignedIn: false })).toEqual({
			kind: "device",
		});
	});

	it("moves a new book into the chosen connection and folder, keeping the file here", async () => {
		setNewBooksPlace(toBucket);
		const d = deps();
		await placeNewImport("b1", d);
		expect(write.toConnection).toHaveBeenCalledWith(
			"b1",
			"c1",
			expect.objectContaining({ folder: "books/new/", keepDeviceCopy: true }),
		);
		expect(moveView("b1")).toBeNull();
	});

	it("starts the Lesefluss cloud upload once the server knows the book", async () => {
		setNewBooksPlace({ kind: "cloud" });
		const order: string[] = [];
		const d = deps({
			pushSync: vi.fn(async () => {
				order.push("push");
			}),
		});
		write.toCloud.mockImplementation(async () => {
			order.push("upload");
		});
		await placeNewImport("b1", d);
		expect(order).toEqual(["push", "upload"]);
	});

	it("keeps today's behaviour on this device: a text book's original goes to the lower tier", async () => {
		state.book = makeBook({
			...state.book,
			positionUnit: "word",
			fileFormat: "epub",
			originalFormat: "epub",
		});
		const d = deps();
		await placeNewImport("b1", d);
		expect(d.queueTextOriginal).toHaveBeenCalledWith("b1");
		expect(write.toCloud).not.toHaveBeenCalled();
		expect(d.listConnections).not.toHaveBeenCalled();
	});

	it("sends a text book's original to the chosen place instead of the lower tier", async () => {
		state.book = makeBook({ ...state.book, positionUnit: "word", originalFormat: "epub" });
		setNewBooksPlace({ kind: "cloud" });
		const d = deps();
		await placeNewImport("b1", d);
		expect(write.toCloud).toHaveBeenCalledWith(expect.objectContaining({ id: "b1" }));
		expect(d.queueTextOriginal).not.toHaveBeenCalled();
	});

	it("moves nothing for a book without a file here, and nothing to a removed connection", async () => {
		setNewBooksPlace(toBucket);
		state.book = makeBook({ ...state.book, filePath: null });
		const d = deps();
		await placeNewImport("b1", d);
		state.book = makeBook({ ...state.book, filePath: `originals/${SHA}.pdf` });
		await placeNewImport("b1", deps({ listConnections: vi.fn(async () => []) }));
		expect(write.toConnection).not.toHaveBeenCalled();
		expect(moveView("b1")).toBeNull();
	});

	it.each([
		["offline", { isOnline: vi.fn(async () => false) }, "OFFLINE"],
		["a server that can't move places", { serverMovesPlaces: vi.fn(async () => false) }, "NOT_YET"],
		["a key the storage refuses", {}, "MOVE_REFUSED"],
	])("records why it stopped when %s, and the book stays here", async (_why, over, code) => {
		setNewBooksPlace(toBucket);
		if (code === "MOVE_REFUSED") write.toConnection.mockRejectedValue(new Error("MOVE_REFUSED"));
		await placeNewImport("b1", deps(over));
		expect(moveView("b1")).toEqual(failedAt(toBucket, code));
		_resetMovesForTests();
		expect(moveView("b1")).toEqual(failedAt(toBucket, code));
	});

	it("records a cloud upload that could not start", async () => {
		setNewBooksPlace({ kind: "cloud" });
		write.toCloud.mockRejectedValue(new Error("FILE_NOT_SYNCABLE"));
		await placeNewImport("b1", deps());
		expect(moveView("b1")).toEqual(failedAt({ kind: "cloud" }, "FILE_NOT_SYNCABLE"));
	});

	it("tries again from the failure and forgets it once stored", async () => {
		setNewBooksPlace(toBucket);
		await placeNewImport("b1", deps({ isOnline: vi.fn(async () => false) }));
		// biome-ignore lint/style/noNonNullAssertion: set in beforeEach.
		await startMove(state.book!, { kind: "new-book", place: toBucket }, deps());
		expect(write.toConnection).toHaveBeenCalled();
		expect(moveView("b1")).toBeNull();
	});

	it("shows the move while it runs and forgets a cancelled one", async () => {
		setNewBooksPlace(toBucket);
		let stop = (_err: Error) => {};
		write.toConnection.mockImplementation(
			(_id, _c, options) =>
				new Promise((_resolve, reject) => {
					(options as { onProgress: (p: unknown) => void }).onProgress({
						step: "writing",
						done: 5,
						total: 10,
					});
					stop = reject;
				}),
		);
		const run = placeNewImport("b1", deps());
		await vi.waitFor(() => expect(write.toConnection).toHaveBeenCalled());
		expect(moveView("b1")).toEqual({
			phase: "storing",
			move: { kind: "new-book", place: toBucket },
			progress: { step: "writing", done: 5, total: 10 },
		});
		stop(new Error("CANCELLED"));
		await run;
		expect(moveView("b1")).toBeNull();
	});
});

describe("moves after a batch import (LESE-397.5)", () => {
	it("moves one book at a time into a connection", async () => {
		setNewBooksPlace(toBucket);
		let active = 0;
		let most = 0;
		write.toConnection.mockImplementation(async () => {
			active++;
			most = Math.max(most, active);
			await new Promise((r) => setTimeout(r, 5));
			active--;
			return "moved";
		});
		await Promise.all(["b1", "b2", "b3"].map((id) => placeNewImport(id, deps())));
		expect(write.toConnection).toHaveBeenCalledTimes(3);
		expect(most).toBe(1);
	});

	it("leaves a Try again behind when the app dies mid-move", async () => {
		setNewBooksPlace(toBucket);
		write.toConnection.mockImplementation(() => new Promise(() => {}));
		void placeNewImport("b1", deps());
		await vi.waitFor(() => expect(write.toConnection).toHaveBeenCalled());
		_resetMovesForTests();
		expect(moveView("b1")).toEqual(failedAt(toBucket, "INTERRUPTED"));
	});

	it("shows no failure once the user cancels a move after import (LESE-413.2)", async () => {
		setNewBooksPlace(toBucket);
		write.toConnection.mockImplementation(() => new Promise(() => {}));
		void placeNewImport("b1", deps());
		await vi.waitFor(() => expect(write.toConnection).toHaveBeenCalled());
		cancelMove("b1", SHA);
		expect(moveView("b1")).toBeNull();
		_resetMovesForTests();
		expect(moveView("b1")).toBeNull();
	});

	it("does not start a second move of the same book", async () => {
		setNewBooksPlace(toBucket);
		const d = deps();
		const move = { kind: "new-book", place: toBucket } as const;
		// biome-ignore lint/style/noNonNullAssertion: set in beforeEach.
		await Promise.all([startMove(state.book!, move, d), startMove(state.book!, move, d)]);
		expect(write.toConnection).toHaveBeenCalledTimes(1);
	});

	it("queues a manual move behind an import's move: one write at a time (LESE-413.2)", async () => {
		setNewBooksPlace(toBucket);
		let release = () => {};
		write.toConnection.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve("moved");
				}),
		);
		const imported = placeNewImport("b1", deps());
		await vi.waitFor(() => expect(write.toConnection).toHaveBeenCalledTimes(1));
		const manual = startMove(
			// biome-ignore lint/style/noNonNullAssertion: set in beforeEach.
			{ ...state.book!, id: "b2" },
			{ kind: "to-connection", connectionId: "c1", fromStorage: false, removeOld: false },
		);
		await new Promise((r) => setTimeout(r, 10));
		expect(write.toConnection).toHaveBeenCalledTimes(1);
		expect(moveView("b2")).toMatchObject({ phase: "storing" });
		release();
		await Promise.all([imported, manual]);
		expect(write.toConnection).toHaveBeenLastCalledWith("b2", "c1", expect.anything());
		expect(moveView("b1")).toBeNull();
		expect(moveView("b2")).toBeNull();
	});
});
