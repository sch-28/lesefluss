import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { Book } from "../../db/schema";
import {
	dropPendingLeave,
	finishPendingLeaves,
	type MoveOutDeps,
	moveBetweenConnections,
	moveOutToCloud,
	moveOutToDevice,
	pendingLeaves,
	removeDeviceCopyOnceStored,
} from "../move-out";
import { pendingRemovals } from "../pending-removals";

const SHA = "a".repeat(64);

const state = vi.hoisted(() => ({
	books: new Map<string, unknown>(),
	account: null as string | null,
}));

vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async (id: string) => state.books.get(id) ?? null,
}));
vi.mock("../../sync/original-upload", () => ({ startOriginalUpload: async () => {} }));
vi.mock("../../sync/session", () => ({ getUserEmail: async () => state.account }));
vi.mock("../../sync/synced-files", () => ({ getSyncedFiles: async () => ({ files: [] }) }));

const atPlace = (over: Partial<Book> = {}) =>
	makeBook({
		id: "b1",
		positionUnit: "page",
		sourceConnectorId: "old",
		sourcePath: "books/a.cbz",
		sourceSha256: SHA,
		filePath: null,
		...over,
	});

function deps(over: Partial<MoveOutDeps> = {}) {
	const log: string[] = [];
	const d: MoveOutDeps & { log: string[] } = {
		log,
		keepOffline: async (book, { onProgress }) => {
			onProgress?.({ received: 5, total: 10, copied: null });
			log.push(`fetch:${book.id}`);
			state.books.set(book.id, { ...book, filePath: "files/a.cbz" });
			return "attached";
		},
		clearPlace: async (bookId, connectionId) => {
			log.push(`clear:${bookId}@${connectionId}`);
			const book = state.books.get(bookId) as Book;
			state.books.set(bookId, { ...book, sourceConnectorId: null, sourcePath: null });
		},
		startUpload: async (book) => {
			log.push(`upload:${book.id}`);
		},
		cloudHolds: async () => new Set(),
		isUploadOpen: async () => true,
		pushSync: async () => {
			log.push("push");
		},
		runRemovals: async (due) => {
			log.push(`remove:${[...due.keys()].join(",")}`);
		},
		toConnection: async (bookId, connectionId, options) => {
			log.push(`to:${bookId}@${connectionId} keep=${options.keepDeviceCopy}`);
			log.push(`old:${options.oldFile?.key ?? "-"}`);
			return "moved";
		},
		...over,
	};
	return d;
}

const keepOld = { removeOld: false };

beforeEach(() => {
	localStorage.clear();
	state.account = null;
	state.books.clear();
	state.books.set("b1", atPlace());
});

describe("moving a file out of the user's storage (LESE-397.4)", () => {
	it("to this device: downloads it first, then clears the place and pushes", async () => {
		const d = deps();
		const progress: number[] = [];
		await moveOutToDevice(
			"b1",
			{ removeOld: false, onProgress: ({ received }) => progress.push(received) },
			d,
		);
		expect(d.log).toEqual(["fetch:b1", "clear:b1@old", "push"]);
		expect(progress).toEqual([5]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("to this device with the file kept here: no download; a ticked old file waits for the push", async () => {
		state.books.set("b1", atPlace({ filePath: "files/a.cbz" }));
		const d = deps();
		await moveOutToDevice("b1", { removeOld: true }, d);
		expect(d.log).toEqual(["clear:b1@old", "push"]);
		expect(pendingRemovals()).toEqual([
			{
				bookId: "b1",
				connectionId: null,
				sha256: SHA,
				device: false,
				cloud: false,
				oldFile: { connectionId: "old", key: "books/a.cbz" },
			},
		]);
	});

	it("leaves the book where it was when the download fails, differs or is stopped", async () => {
		const failing = deps({
			keepOffline: async () => {
				throw new Error("SOURCE_NOT_FOUND");
			},
		});
		await expect(moveOutToDevice("b1", keepOld, failing)).rejects.toThrow("SOURCE_NOT_FOUND");
		const different = deps({ keepOffline: async () => "different" });
		await expect(moveOutToCloud("b1", keepOld, different)).rejects.toThrow(
			"MOVE_FETCHED_DIFFERENT",
		);
		const controller = new AbortController();
		const stopped = deps({
			keepOffline: async (book) => {
				state.books.set(book.id, { ...book, filePath: "files/a.cbz" });
				controller.abort();
				return "attached";
			},
		});
		await expect(
			moveOutToDevice("b1", { removeOld: false, signal: controller.signal }, stopped),
		).rejects.toThrow("CANCELLED");
		for (const d of [failing, different, stopped]) expect(d.log).not.toContain("clear:b1@old");
		expect(pendingLeaves()).toEqual([]);
	});

	it("refuses a book without a place, or one deleted meanwhile", async () => {
		state.books.set("b1", atPlace({ sourceConnectorId: null, sourcePath: null }));
		await expect(moveOutToDevice("b1", keepOld, deps())).rejects.toThrow("MOVE_GONE");
		state.books.set("b1", atPlace({ deleted: true }));
		await expect(moveOutToCloud("b1", keepOld, deps())).rejects.toThrow("MOVE_GONE");
	});

	it("to Lesefluss cloud: uploads, and clears the place only once the upload is stored", async () => {
		const d = deps();
		await expect(moveOutToCloud("b1", { removeOld: true }, d)).resolves.toBe("uploading");
		expect(d.log).toEqual(["fetch:b1", "upload:b1"]);
		expect(pendingLeaves()).toHaveLength(1);

		await finishPendingLeaves(d);
		expect(d.log).not.toContain("clear:b1@old");
		expect(pendingLeaves()).toHaveLength(1);

		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log.slice(2)).toEqual(["clear:b1@old", "push"]);
		expect(pendingLeaves()).toEqual([]);
		expect(pendingRemovals()).toEqual([
			expect.objectContaining({ connectionId: null, cloud: false, oldFile: expect.anything() }),
		]);
	});

	it("keeps the place when the upload was stopped, or the book moved again", async () => {
		const d = deps();
		await moveOutToCloud("b1", keepOld, d);
		await finishPendingLeaves({ ...d, isUploadOpen: async () => false });
		expect(pendingLeaves()).toEqual([]);

		await moveOutToCloud("b1", keepOld, d);
		state.books.set("b1", atPlace({ sourceConnectorId: "new", filePath: "files/a.cbz" }));
		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log).not.toContain("clear:b1@old");
		expect(pendingLeaves()).toEqual([]);

		await moveOutToCloud("b1", keepOld, d);
		dropPendingLeave("b1");
		expect(pendingLeaves()).toEqual([]);
	});

	it("clears the place when the upload was stored while the list was being read", async () => {
		const d = deps();
		await moveOutToCloud("b1", keepOld, d);
		let lists = 0;
		await finishPendingLeaves({
			...d,
			cloudHolds: async () => (lists++ === 0 ? new Set() : new Set([SHA])),
			isUploadOpen: async () => false,
		});
		expect(d.log).toContain("clear:b1@old");
		expect(pendingLeaves()).toEqual([]);
	});

	it("clears nothing for a leave that no longer matches the book's file", async () => {
		const d = deps();
		await moveOutToCloud("b1", { removeOld: true }, d);
		state.books.set("b1", atPlace({ sourceSha256: "b".repeat(64) }));
		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log).not.toContain("clear:b1@old");

		state.books.set("b1", atPlace());
		await moveOutToCloud("b1", { removeOld: true }, d);
		state.books.set("b1", atPlace({ sourcePath: "books/renamed.cbz" }));
		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log).toContain("clear:b1@old");
		expect(pendingRemovals()).toEqual([]);
	});

	it("ignores a stored leave whose old file names another connection", async () => {
		const d = deps();
		await moveOutToCloud("b1", { removeOld: true }, d);
		const [entry] = pendingLeaves();
		localStorage.setItem(
			"lesefluss:pending-leaves",
			JSON.stringify([{ ...entry, oldFile: { ...entry.oldFile, connectionId: "other" } }]),
		);
		expect(pendingLeaves()).toEqual([]);
	});

	it("removes this device's copy only after the upload is stored, when asked (D10)", async () => {
		const d = deps();
		await moveOutToCloud("b1", { removeOld: false, removeDeviceCopy: true }, d);
		await finishPendingLeaves(d);
		expect(pendingRemovals()).toEqual([]);

		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log.slice(2)).toEqual(["clear:b1@old", "push"]);
		// Waits for the push that carries the cleared place, like every other device copy.
		expect(pendingRemovals()).toEqual([
			{ bookId: "b1", connectionId: null, sha256: SHA, device: true, cloud: false },
		]);
	});

	it("frees an upload's device copy from this device once Lesefluss cloud holds it (D10)", async () => {
		state.books.set("b1", atPlace({ sourceConnectorId: null, sourcePath: null }));
		const d = deps();
		await removeDeviceCopyOnceStored("b1", SHA);
		await finishPendingLeaves(d);
		expect(d.log).toEqual([]);
		expect(pendingLeaves()).toHaveLength(1);

		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log).toEqual(["remove:b1"]);
		expect(pendingLeaves()).toEqual([]);
		expect(pendingRemovals()).toEqual([
			{ bookId: "b1", connectionId: null, sha256: SHA, device: true, cloud: false },
		]);
	});

	it("keeps an upload's device copy when the upload was stopped, or the book moved meanwhile (D10)", async () => {
		state.books.set("b1", atPlace({ sourceConnectorId: null, sourcePath: null }));
		const d = deps();
		await removeDeviceCopyOnceStored("b1", SHA);
		await finishPendingLeaves({ ...d, isUploadOpen: async () => false });
		expect(pendingLeaves()).toEqual([]);

		await removeDeviceCopyOnceStored("b1", SHA);
		state.books.set("b1", atPlace({ sourceConnectorId: "new" }));
		await finishPendingLeaves({ ...d, cloudHolds: async () => new Set([SHA]) });
		expect(d.log).toEqual([]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("leaves another account's move into Lesefluss cloud alone, for that account to finish", async () => {
		state.books.set("b1", atPlace({ sourceConnectorId: null, sourcePath: null }));
		state.account = "a@example.com";
		await removeDeviceCopyOnceStored("b1", SHA);
		state.account = "b@example.com";
		const d = deps({ cloudHolds: async () => new Set([SHA]), isUploadOpen: async () => false });
		await finishPendingLeaves(d);
		expect(d.log).toEqual([]);
		expect(pendingLeaves()).toHaveLength(1);
		expect(pendingRemovals()).toEqual([]);

		state.account = "a@example.com";
		await finishPendingLeaves(d);
		expect(d.log).toEqual(["remove:b1"]);
		expect(pendingRemovals()).toEqual([
			{
				bookId: "b1",
				connectionId: null,
				sha256: SHA,
				device: true,
				cloud: false,
				account: "a@example.com",
			},
		]);
	});

	it("records no leave when the upload can't start", async () => {
		const d = deps({
			startUpload: async () => {
				throw new Error("UPLOAD_NOT_ALLOWED");
			},
		});
		await expect(moveOutToCloud("b1", keepOld, d)).rejects.toThrow("UPLOAD_NOT_ALLOWED");
		expect(pendingLeaves()).toEqual([]);
	});

	it("into another connection: a downloaded file goes again, one kept here stays", async () => {
		const d = deps();
		await moveBetweenConnections("b1", "new", { removeOld: true }, undefined, d);
		expect(d.log).toEqual(["fetch:b1", "to:b1@new keep=false", "old:books/a.cbz"]);

		state.books.set("b1", atPlace({ filePath: "files/a.cbz" }));
		const kept = deps();
		await moveBetweenConnections("b1", "new", keepOld, undefined, kept);
		expect(kept.log).toEqual(["to:b1@new keep=true", "old:-"]);
	});
});
