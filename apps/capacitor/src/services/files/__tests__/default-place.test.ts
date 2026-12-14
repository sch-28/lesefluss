import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { Book } from "../../db/schema";

const state = vi.hoisted(() => ({ book: null as Book | null }));
vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async () => state.book,
}));

const {
	_resetNewBookMovesForTests,
	effectivePlace,
	moveNewBook,
	newBookMoveView,
	newBooksPlace,
	placeNewImport,
	setNewBooksPlace,
} = await import("../default-place");
type PlaceDeps = import("../default-place").PlaceDeps;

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
		toCloud: vi.fn(async (_id: string) => {}),
		queueTextOriginal: vi.fn(async (_id: string) => {}),
		toConnection: vi.fn(async (_id: string, _c: string, _o: unknown) => "moved"),
		invalidateBooks: vi.fn(),
		...over,
	};
	return d satisfies PlaceDeps;
}

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem("lesefluss:connector-write:c1", "store-and-remove");
	_resetNewBookMovesForTests();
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
		expect(d.toConnection).toHaveBeenCalledWith(
			"b1",
			"c1",
			expect.objectContaining({ folder: "books/new/" }),
		);
		expect(d.invalidateBooks).toHaveBeenCalled();
		expect(newBookMoveView("b1")).toBeNull();
	});

	it("starts the Lesefluss cloud upload once the server knows the book", async () => {
		setNewBooksPlace({ kind: "cloud" });
		const order: string[] = [];
		const d = deps({
			pushSync: vi.fn(async () => {
				order.push("push");
			}),
			toCloud: vi.fn(async () => {
				order.push("upload");
			}),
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
		expect(d.toCloud).not.toHaveBeenCalled();
		expect(d.listConnections).not.toHaveBeenCalled();
	});

	it("sends a text book's original to the chosen place instead of the lower tier", async () => {
		state.book = makeBook({ ...state.book, positionUnit: "word", originalFormat: "epub" });
		setNewBooksPlace({ kind: "cloud" });
		const d = deps();
		await placeNewImport("b1", d);
		expect(d.toCloud).toHaveBeenCalledWith("b1");
		expect(d.queueTextOriginal).not.toHaveBeenCalled();
	});

	it("moves nothing for a book without a file here, and nothing to a removed connection", async () => {
		setNewBooksPlace(toBucket);
		state.book = makeBook({ ...state.book, filePath: null });
		const d = deps();
		await placeNewImport("b1", d);
		state.book = makeBook({ ...state.book, filePath: `originals/${SHA}.pdf` });
		await placeNewImport("b1", deps({ listConnections: vi.fn(async () => []) }));
		expect(d.toConnection).not.toHaveBeenCalled();
		expect(newBookMoveView("b1")).toBeNull();
	});

	it.each([
		["offline", { isOnline: vi.fn(async () => false) }, "OFFLINE"],
		["a server that can't move places", { serverMovesPlaces: vi.fn(async () => false) }, "NOT_YET"],
		[
			"a key the storage refuses",
			{
				toConnection: vi.fn(async () => {
					throw new Error("MOVE_REFUSED");
				}),
			},
			"MOVE_REFUSED",
		],
	])("records why it stopped when %s, and the book stays here", async (_why, over, code) => {
		setNewBooksPlace(toBucket);
		await placeNewImport("b1", deps(over));
		expect(newBookMoveView("b1")).toEqual({ kind: "failed", failure: { place: toBucket, code } });
		_resetNewBookMovesForTests();
		expect(newBookMoveView("b1")).toEqual({ kind: "failed", failure: { place: toBucket, code } });
	});

	it("records a cloud upload that could not start", async () => {
		setNewBooksPlace({ kind: "cloud" });
		await placeNewImport(
			"b1",
			deps({
				toCloud: vi.fn(async () => {
					throw new Error("FILE_NOT_SYNCABLE");
				}),
			}),
		);
		expect(newBookMoveView("b1")).toEqual({
			kind: "failed",
			failure: { place: { kind: "cloud" }, code: "FILE_NOT_SYNCABLE" },
		});
	});

	it("tries again from the failure and forgets it once stored", async () => {
		setNewBooksPlace(toBucket);
		await placeNewImport("b1", deps({ isOnline: vi.fn(async () => false) }));
		const d = deps();
		await moveNewBook("b1", toBucket, d);
		expect(d.toConnection).toHaveBeenCalled();
		expect(newBookMoveView("b1")).toBeNull();
	});

	it("shows the move while it runs and forgets a cancelled one", async () => {
		setNewBooksPlace(toBucket);
		let stop = (_err: Error) => {};
		const d = deps({
			toConnection: vi.fn(
				(_id: string, _c: string, options: { onProgress: (p: never) => void }) =>
					new Promise<string>((_resolve, reject) => {
						options.onProgress({ step: "writing", done: 5, total: 10 } as never);
						stop = reject;
					}),
			),
		});
		const run = placeNewImport("b1", d);
		await vi.waitFor(() => expect(d.toConnection).toHaveBeenCalled());
		expect(newBookMoveView("b1")).toEqual({
			kind: "storing",
			connectionId: "c1",
			progress: { step: "writing", done: 5, total: 10 },
		});
		stop(new Error("CANCELLED"));
		await run;
		expect(newBookMoveView("b1")).toBeNull();
	});
});

describe("moves after a batch import (LESE-397.5)", () => {
	it("moves one book at a time into a connection", async () => {
		setNewBooksPlace(toBucket);
		let active = 0;
		let most = 0;
		const d = deps({
			toConnection: vi.fn(async () => {
				active++;
				most = Math.max(most, active);
				await new Promise((r) => setTimeout(r, 5));
				active--;
				return "moved";
			}),
		});
		await Promise.all(["b1", "b2", "b3"].map((id) => placeNewImport(id, d)));
		expect(d.toConnection).toHaveBeenCalledTimes(3);
		expect(most).toBe(1);
	});

	it("leaves a Try again behind when the app dies mid-move", async () => {
		setNewBooksPlace(toBucket);
		const d = deps({ toConnection: vi.fn(() => new Promise<string>(() => {})) });
		void placeNewImport("b1", d);
		await vi.waitFor(() => expect(d.toConnection).toHaveBeenCalled());
		_resetNewBookMovesForTests();
		expect(newBookMoveView("b1")).toEqual({
			kind: "failed",
			failure: { place: toBucket, code: "INTERRUPTED" },
		});
	});

	it("does not start a second move of the same book", async () => {
		setNewBooksPlace(toBucket);
		const d = deps();
		await Promise.all([moveNewBook("b1", toBucket, d), moveNewBook("b1", toBucket, d)]);
		expect(d.toConnection).toHaveBeenCalledTimes(1);
	});
});
