import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { ConnectorHttpError } from "../../connectors/connector-http";
import type { Book } from "../../db/schema";
import { keptOldFileOf } from "../old-file-notices";
import { addPendingRemoval, pendingRemovals, runPendingRemovals } from "../pending-removals";

const SHA = "a".repeat(64);

const state = vi.hoisted(() => ({
	books: new Map<string, unknown>(),
	done: [] as string[],
	failOnce: false,
	deviceFailsOnce: false,
	account: null as string | null,
	emailFails: false,
	onCloud: null as (() => Promise<void>) | null,
	inCloud: [] as string[],
	deleteAnswer: 204 as number | Error,
	places: new Map<string, Map<string, string>>(),
	buckets: { c0: "books", c1: "office", c2: "books" } as Record<string, string>,
}));

vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async (id: string) => state.books.get(id) ?? null,
	getBookIdsBySource: async (connectionId: string) => state.places.get(connectionId) ?? new Map(),
}));
vi.mock("../../db/queries", () => ({
	queries: {
		getConnectors: async () =>
			Object.keys(state.buckets).map((id) => ({ id, kind: "s3", sharedBy: null })),
	},
}));
vi.mock("../../connectors/secrets", () => ({
	loadConnectorConfig: async (id: string) =>
		state.buckets[id] ? { kind: "s3", bucket: state.buckets[id] } : null,
}));
vi.mock("../../connectors/connector-write", () => ({
	connectorWrite: async (connectionId: string, op: { op: string; key: string }) => {
		state.done.push(`${op.op}:${connectionId}/${op.key}`);
		if (state.deleteAnswer instanceof Error) throw state.deleteAnswer;
		return { status: state.deleteAnswer, etag: null, body: null };
	},
}));
vi.mock("../../sync/original-upload", () => ({
	forgetOriginalUpload: async (id: string) => {
		state.done.push(`forget:${id}`);
	},
}));
vi.mock("../../sync/synced-files", () => ({
	getSyncedFiles: async () => ({ files: state.inCloud.map((sha256) => ({ sha256 })) }),
	stopSyncingFile: async (sha: string) => {
		if (state.failOnce) {
			state.failOnce = false;
			throw new Error("offline");
		}
		state.done.push(`cloud:${sha.slice(0, 4)}`);
		await state.onCloud?.();
	},
}));
vi.mock("../../sync/session", () => ({
	getUserEmail: async () => {
		if (state.emailFails) throw new Error("preferences unreadable");
		return state.account;
	},
}));
vi.mock("../../connectors/streamed-book", () => ({
	stopKeepingOffline: async (id: string, options?: { heldByCloud?: boolean }) => {
		if (state.deviceFailsOnce) {
			state.deviceFailsOnce = false;
			throw new Error("file busy");
		}
		state.done.push(`device:${id}${options?.heldByCloud ? " held by cloud" : ""}`);
	},
}));

const moved = (over: Partial<Book> = {}) =>
	makeBook({ id: "b1", positionUnit: "page", sourceConnectorId: "c1", sourcePath: "k", ...over });

beforeEach(() => {
	localStorage.clear();
	state.books.clear();
	state.inCloud = [];
	state.done = [];
	state.failOnce = false;
	state.deviceFailsOnce = false;
	state.account = null;
	state.emailFails = false;
	state.onCloud = null;
	state.deleteAnswer = 204;
	state.places = new Map();
});

describe("a moved book's old copies", () => {
	it("go only once a push carried the book, the device file only when not kept", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		await runPendingRemovals(new Map([["other", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);

		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa", "device:b1"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("free the device copy of a book that left for Lesefluss cloud, keeping the cloud's (D10)", async () => {
		state.inCloud = [SHA];
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: true,
			cloud: false,
		});
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual(["device:b1 held by cloud"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("free the device copy after a move into Lesefluss cloud on any later run, as no push carries it (D10)", async () => {
		state.inCloud = [SHA];
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: true,
			cloud: false,
		});
		await runPendingRemovals(new Map());
		expect(state.done).toEqual(["device:b1 held by cloud"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("keep the device copy when the cloud no longer holds the file by then (D10)", async () => {
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: true,
			cloud: false,
		});
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual([]);
	});

	it("stay after a push that carried the book at its old place", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);
	});

	it("honour a push that lands while an earlier run is still freeing", async () => {
		state.books.set("b1", moved());
		state.books.set("b2", moved({ id: "b2" }));
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		const first = runPendingRemovals(new Map([["b1", "c1"]]));
		await addPendingRemoval({
			bookId: "b2",
			connectionId: "c1",
			sha256: "b".repeat(64),
			device: false,
		});
		await Promise.all([first, runPendingRemovals(new Map([["b2", "c1"]]))]);
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa", "forget:b2", "cloud:bbbb"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("keep the entry of a second move of the same book made while the first is freed (LESE-413.2)", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		const again = { bookId: "b1", connectionId: "c2", sha256: SHA, device: true };
		state.onCloud = () => {
			state.onCloud = null;
			return addPendingRemoval(again);
		};
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(pendingRemovals()).toEqual([again]);
	});

	it("keep the device file when the user kept it", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa"]);
	});

	it("stay when a book moved elsewhere meanwhile, and the entry is dropped", async () => {
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("are tried again after the next push when freeing failed", async () => {
		state.books.set("b1", moved());
		state.failOnce = true;
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(pendingRemovals()).toHaveLength(1);
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toContain("cloud:aaaa");
		expect(pendingRemovals()).toEqual([]);
	});

	it("retry a failed device-copy removal after a cloud move on a later run, without a push (D10)", async () => {
		state.inCloud = [SHA];
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		state.deviceFailsOnce = true;
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: true,
			cloud: false,
		});
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);

		await runPendingRemovals(new Map());
		expect(state.done).toEqual(["device:b1 held by cloud"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("retry the device-copy removal only while the cloud still holds the file, else keep the copy (D10)", async () => {
		state.inCloud = [SHA];
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		state.deviceFailsOnce = true;
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: true,
			cloud: false,
		});
		await runPendingRemovals(new Map([["b1", null]]));
		state.inCloud = [];
		await runPendingRemovals(new Map());
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("are never applied while another account is signed in, and kept for the one that queued them", async () => {
		state.books.set("b1", moved());
		state.account = "a@example.com";
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });

		state.account = "b@example.com";
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
		state.account = null;
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);

		state.account = "a@example.com";
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa", "device:b1"]);
		expect(pendingRemovals()).toEqual([]);
	});

	it("queued signed out are never applied to an account that signs in later", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		state.account = "b@example.com";
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
	});

	it("stop a run when another account signs in during it, keeping the rest for their own", async () => {
		state.books.set("b1", moved());
		state.books.set("b2", moved({ id: "b2" }));
		state.account = "a@example.com";
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		await addPendingRemoval({ bookId: "b2", connectionId: "c1", sha256: SHA, device: false });
		state.onCloud = async () => {
			state.account = "b@example.com";
		};
		await runPendingRemovals(
			new Map([
				["b1", "c1"],
				["b2", "c1"],
			]),
		);
		expect(state.done).toEqual(["forget:b1", "cloud:aaaa"]);
		expect(pendingRemovals().map((e) => e.bookId)).toEqual(["b2"]);
	});

	it("run nothing while the signed-in account can't be read", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: false });
		state.emailFails = true;
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([]);
		expect(pendingRemovals()).toHaveLength(1);
	});

	it("keep one entry per book, the latest move's", async () => {
		await addPendingRemoval({ bookId: "b1", connectionId: "c1", sha256: SHA, device: true });
		await addPendingRemoval({ bookId: "b1", connectionId: "c2", sha256: SHA, device: false });
		expect(pendingRemovals()).toEqual([
			{ bookId: "b1", connectionId: "c2", sha256: SHA, device: false },
		]);
	});
});

describe("leaving the user's storage (LESE-397.4)", () => {
	const old = { connectionId: "c0", key: "books/old.epub" };

	it("frees nothing in Lesefluss cloud once the book left for it, and removes the ticked old file", async () => {
		state.books.set("b1", moved({ sourceConnectorId: null, sourcePath: null }));
		await addPendingRemoval({
			bookId: "b1",
			connectionId: null,
			sha256: SHA,
			device: false,
			cloud: false,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b1", "c0"]]));
		expect(state.done).toEqual([]);
		await runPendingRemovals(new Map([["b1", null]]));
		expect(state.done).toEqual(["deleteObject:c0/books/old.epub"]);
		expect(pendingRemovals()).toEqual([]);
		expect(keptOldFileOf("b1")).toBeNull();
	});

	it("removes the old file after a move between connections, alongside the cloud copy", async () => {
		state.books.set("b1", moved());
		await addPendingRemoval({
			bookId: "b1",
			connectionId: "c1",
			sha256: SHA,
			device: true,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(state.done).toEqual([
			"forget:b1",
			"cloud:aaaa",
			"device:b1",
			"deleteObject:c0/books/old.epub",
		]);
	});

	it("counts an old file already gone as removed", async () => {
		state.books.set("b1", moved());
		state.deleteAnswer = 404;
		await addPendingRemoval({
			bookId: "b1",
			connectionId: "c1",
			sha256: SHA,
			device: false,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(keptOldFileOf("b1")).toBeNull();
	});

	it("keeps the old file, says so and doesn't retry, when the key refuses or the removal fails", async () => {
		state.books.set("b1", moved());
		state.deleteAnswer = new ConnectorHttpError("refused", "403");
		await addPendingRemoval({
			bookId: "b1",
			connectionId: "c1",
			sha256: SHA,
			device: false,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b1", "c1"]]));
		expect(keptOldFileOf("b1")).toMatchObject({ ...old, reason: "refused" });
		expect(pendingRemovals()).toEqual([]);

		state.books.set("b2", moved({ id: "b2" }));
		state.deleteAnswer = 500;
		await addPendingRemoval({
			bookId: "b2",
			connectionId: "c1",
			sha256: SHA,
			device: false,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b2", "c1"]]));
		expect(keptOldFileOf("b2")).toMatchObject({ reason: "failed" });
	});

	it("leaves the old file while another book is still read from it, in that bucket only", async () => {
		const run = async () => {
			state.done = [];
			state.books.set("b1", moved());
			await addPendingRemoval({
				bookId: "b1",
				connectionId: "c1",
				sha256: SHA,
				device: false,
				oldFile: old,
			});
			await runPendingRemovals(new Map([["b1", "c1"]]));
		};
		state.places = new Map([["c1", new Map([["books/old.epub", "b9"]])]]);
		await run();
		expect(state.done).toContain("deleteObject:c0/books/old.epub");

		state.places = new Map([["c0", new Map([["books/old.epub", "b9"]])]]);
		await run();
		expect(state.done).not.toContain("deleteObject:c0/books/old.epub");
		expect(keptOldFileOf("b1")).toBeNull();
	});

	it("never removes the moved book's new file when both connections name the same bucket", async () => {
		state.books.set("b1", moved({ sourceConnectorId: "c2", sourcePath: "books/old.epub" }));
		state.places = new Map([["c2", new Map([["books/old.epub", "b1"]])]]);
		await addPendingRemoval({
			bookId: "b1",
			connectionId: "c2",
			sha256: SHA,
			device: true,
			oldFile: old,
		});
		await runPendingRemovals(new Map([["b1", "c2"]]));
		expect(state.done).not.toContain("deleteObject:c0/books/old.epub");
		expect(keptOldFileOf("b1")).toBeNull();
	});

	it("keeps the old file, saying so, when its connection's bucket can't be read", async () => {
		state.books.set("b1", moved());
		delete state.buckets.c0;
		try {
			await addPendingRemoval({
				bookId: "b1",
				connectionId: "c1",
				sha256: SHA,
				device: false,
				oldFile: old,
			});
			await runPendingRemovals(new Map([["b1", "c1"]]));
		} finally {
			state.buckets.c0 = "books";
		}
		expect(state.done).not.toContain("deleteObject:c0/books/old.epub");
		expect(keptOldFileOf("b1")).toMatchObject({ reason: "failed" });
	});

	it("drops an entry whose old file is malformed, keeping well-formed ones", () => {
		localStorage.setItem(
			"lesefluss:pending-removals",
			JSON.stringify([
				{ bookId: "b1", connectionId: null, sha256: SHA, device: false, oldFile: { key: 1 } },
				{ bookId: "b2", connectionId: null, sha256: SHA, device: false, cloud: false },
			]),
		);
		expect(pendingRemovals().map((e) => e.bookId)).toEqual(["b2"]);
	});
});
