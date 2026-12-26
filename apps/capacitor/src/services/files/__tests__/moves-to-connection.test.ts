import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { Book } from "../../db/schema";

const state = vi.hoisted(() => ({ book: null as Book | null }));
const calls = vi.hoisted(() => ({
	toConnection: vi.fn(async (_id: string, _c: string, _o: unknown): Promise<unknown> => "moved"),
	between: vi.fn(async (_id: string, _c: string, _o: unknown): Promise<unknown> => "moved"),
	download: vi.fn(async (_book: Book, _o: unknown): Promise<string> => "attached"),
}));
vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async (id: string) => (state.book ? { ...state.book, id } : null),
}));
vi.mock("../move", () => ({
	moveToConnection: (id: string, c: string, o: unknown) => calls.toConnection(id, c, o),
}));
vi.mock("../move-out", async (importOriginal) => ({
	...(await importOriginal<typeof import("../move-out")>()),
	moveBetweenConnections: (id: string, c: string, o: unknown) => calls.between(id, c, o),
}));
vi.mock("../../sync/original-download", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/original-download")>()),
	downloadOriginalFile: (book: Book, o: unknown) => calls.download(book, o),
}));

const { _resetMovesForTests, forgetMoveNotices, moveView, startMove } = await import("../moves");

const SHA = "a".repeat(64);
const toConnection = (over: Record<string, unknown> = {}) =>
	({
		kind: "to-connection",
		connectionId: "c1",
		fromStorage: false,
		removeOld: false,
		...over,
	}) as const;

beforeEach(() => {
	localStorage.clear();
	_resetMovesForTests();
	calls.toConnection.mockReset().mockResolvedValue("moved");
	calls.between.mockReset().mockResolvedValue("moved");
	calls.download.mockReset().mockResolvedValue("attached");
	state.book = makeBook({ id: "b1", sourceSha256: SHA, filePath: "originals/b1.epub" });
});

describe("Move into the user's own storage (LESE-412.4)", () => {
	it("stores into the picked folder and removes this device's copy when asked", async () => {
		const book = state.book as Book;
		await startMove(book, toConnection({ folder: "books/new/", keepDeviceCopy: false }));
		expect(calls.download).not.toHaveBeenCalled();
		expect(calls.toConnection).toHaveBeenCalledWith(
			"b1",
			"c1",
			expect.objectContaining({ folder: "books/new/", keepDeviceCopy: false }),
		);
		expect(moveView("b1")).toBeNull();
	});

	it("keeps a file that was here when the switch was not given", async () => {
		await startMove(state.book as Book, toConnection());
		const options = calls.toConnection.mock.calls[0]?.[2] as Record<string, unknown>;
		expect(options.keepDeviceCopy).toBe(true);
		expect(options).not.toHaveProperty("folder");
	});

	it("downloads Lesefluss cloud's copy first when the file is not here", async () => {
		state.book = makeBook({ id: "b1", sourceSha256: SHA, filePath: null });
		await startMove(state.book, toConnection());
		expect(calls.download).toHaveBeenCalledOnce();
		const options = calls.toConnection.mock.calls[0]?.[2] as Record<string, unknown>;
		expect(options.keepDeviceCopy).toBe(false);
	});

	it("keeps the fetched file when the user turned removing it off", async () => {
		state.book = makeBook({ id: "b1", sourceSha256: SHA, filePath: null });
		await startMove(state.book, toConnection({ keepDeviceCopy: true }));
		const options = calls.toConnection.mock.calls[0]?.[2] as Record<string, unknown>;
		expect(options.keepDeviceCopy).toBe(true);
	});

	it("stops without storing when the download did not attach the file", async () => {
		state.book = makeBook({ id: "b1", sourceSha256: SHA, filePath: null });
		calls.download.mockResolvedValue("gone");
		await startMove(state.book, toConnection());
		expect(calls.toConnection).not.toHaveBeenCalled();
		expect(moveView("b1")).toMatchObject({ phase: "failed", failure: { code: "gone" } });
	});

	it("passes the folder and the switch on a move between connections", async () => {
		await startMove(
			state.book as Book,
			toConnection({ fromStorage: true, folder: "a/", keepDeviceCopy: false }),
		);
		expect(calls.between).toHaveBeenCalledWith(
			"b1",
			"c1",
			expect.objectContaining({ folder: "a/", keepDeviceCopy: false }),
		);
	});
});

describe("a deleted book's move notices", () => {
	it("are cleared from storage", () => {
		localStorage.setItem("lesefluss:new-book-move-failed:b1", JSON.stringify({ code: "X" }));
		localStorage.setItem(
			"lesefluss:old-files-kept",
			JSON.stringify([{ bookId: "b1", connectionId: "c", key: "k", reason: "failed" }]),
		);
		forgetMoveNotices("b1");
		expect(localStorage.getItem("lesefluss:new-book-move-failed:b1")).toBeNull();
		expect(localStorage.getItem("lesefluss:old-files-kept")).toBeNull();
	});
});
