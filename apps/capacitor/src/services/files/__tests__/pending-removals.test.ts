import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { Book } from "../../db/schema";
import { addPendingRemoval, pendingRemovals, runPendingRemovals } from "../pending-removals";

const SHA = "a".repeat(64);

const state = vi.hoisted(() => ({
	books: new Map<string, unknown>(),
	done: [] as string[],
	failOnce: false,
}));

vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async (id: string) => state.books.get(id) ?? null,
}));
vi.mock("../../sync/original-upload", () => ({
	forgetOriginalUpload: async (id: string) => {
		state.done.push(`forget:${id}`);
	},
}));
vi.mock("../../sync/synced-files", () => ({
	stopSyncingFile: async (sha: string) => {
		if (state.failOnce) {
			state.failOnce = false;
			throw new Error("offline");
		}
		state.done.push(`cloud:${sha.slice(0, 4)}`);
	},
}));
vi.mock("../../connectors/streamed-book", () => ({
	stopKeepingOffline: async (id: string) => {
		state.done.push(`device:${id}`);
	},
}));

const moved = (over: Partial<Book> = {}) =>
	makeBook({ id: "b1", positionUnit: "page", sourceConnectorId: "c1", sourcePath: "k", ...over });

beforeEach(() => {
	localStorage.clear();
	state.books.clear();
	state.done = [];
	state.failOnce = false;
});

describe("a moved book's old copies", () => {
	it("go only once a push carried the book, the device file only when not kept", async () => {
		state.books.set("b1", moved());
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		await runPendingRemovals(new Map([["other", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);

		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa", "device:b1"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("stay after a push that carried the book at its old place", async () => {
		state.books.set("b1", moved());
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);
	});

	it("honour a push that lands while an earlier run is still freeing", async () => {
		state.books.set("b1", moved());
		state.books.set("b2", moved({ id: "b2" }));
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		const first = runPendingRemovals(new Map([["b1", "c1"]]));
		addPendingRemoval({ bookId: "b2", connectionId: "c1", sha256: "b".repeat(64), device: false });
		await Promise.all([first, runPendingRemovals(new Map([["b2", "c1"]]))]);
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa", "forget:b2", "cloud:bbbb"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("keep the device file when the user kept it", async () => {
		state.books.set("b1", moved());
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa"]);
	});

	it("stay when a book moved elsewhere meanwhile, and the entry is dropped", async () => {
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("are tried again after the next push when freeing failed", async () => {
		state.books.set("b1", moved());
		state.failOnce = true;
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(pendingRemovals()).toHaveLength(1);
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toContain("cloud:aaaa");
		expect(pendingRemovals()).toEqual([]);
	});

	it("keep one entry per book, the latest move's", () => {
		addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		addPendingRemoval({ bookId: "b1", connectionId: "c2", sha256: SHA, device: false });
		expect(pendingRemovals()).toEqual([
			{ bookId: "b1", connectionId: "c2", sha256: SHA, device: false },
		]);
	});
});
