// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../../services/db/__tests__/test-db";

const store = new Map<string, string>();
vi.stubGlobal("window", globalThis);
vi.stubGlobal("localStorage", {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => store.set(k, v),
	removeItem: (k: string) => store.delete(k),
	clear: () => store.clear(),
	get length() {
		return store.size;
	},
	key: (i: number) => [...store.keys()][i] ?? null,
});

const { db, raw, close } = createTestDb();
vi.mock("../../../services/db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const sync = vi.hoisted(() => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../../services/sync", () => sync);
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("../../../components/toast", () => ({ toast }));
vi.mock("../../../services/telemetry", () => ({
	reportEvent: vi.fn(),
	errorMessage: (e: unknown) => String(e),
}));

const { writeBookPosition, writeOutsidePosition, requestSyncPush } = await import(
	"../position-write"
);
const { readPendingPosition } = await import("../../../services/pending-position");
const { _resetOwnRevisionsForTests, isOwnRevision, loadOwnRevisions, recordOwnRevision } =
	await import("../../../services/position-revisions");
const { decideExternalPosition } = await import("../external-position");
const { reconcilePendingPositions } = await import("../../../services/db/reconcile-positions");
const { queries } = await import("../../../services/db/queries");
const { bookKeys } = await import("../../../services/db/hooks/query-keys");

const row = () =>
	raw.prepare("SELECT word_position, updated_at, last_read FROM books WHERE id = 'b1'").get() as {
		word_position: number;
		updated_at: number;
		last_read: number;
	};

beforeEach(() => {
	localStorage.clear();
	vi.clearAllMocks();
	_resetOwnRevisionsForTests();
	raw.exec("DELETE FROM books");
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, last_read)
			 VALUES ('b1', 'Book', 'epub', 1, 100, 1000, 0, 500, 0, 1000, 1000, 1000)`,
		)
		.run();
});

describe("writeBookPosition", () => {
	it("writes the row, clears the pending mirror once it lands, and records its own revision", async () => {
		const qc = new QueryClient();
		const write = writeBookPosition(qc, {
			bookId: "b1",
			seriesId: null,
			word: 150,
			baseRev: 1000,
			contentRev: 1,
		});
		// Mirrored before the async write, so a teardown mid-write can recover it.
		expect(readPendingPosition("b1")?.word).toBe(150);

		expect(await write.outcome).toEqual({ kind: "written" });
		expect(row().word_position).toBe(150);
		expect(row().updated_at).toBe(write.stamp);
		expect(readPendingPosition("b1")).toBeNull();
		expect(isOwnRevision("b1", write.stamp)).toBe(true);
	});

	it("reports a newer row instead of replacing it", async () => {
		raw.exec("UPDATE books SET word_position = 400, updated_at = 5000 WHERE id = 'b1'");
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word: 150,
			baseRev: 1000,
			contentRev: 1,
		});
		expect(await write.outcome).toEqual({
			kind: "stale",
			row: { wordPosition: 400, updatedAt: 5000 },
		});
		expect(row().word_position).toBe(400);
		expect(readPendingPosition("b1")).toBeNull();
	});

	it("keeps the pending mirror and tells the user when the DB write throws", async () => {
		const spy = vi.spyOn(queries, "writeReaderPosition").mockRejectedValueOnce(new Error("busy"));
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word: 170,
			baseRev: 1000,
			contentRev: 1,
		});
		expect(await write.outcome).toEqual({ kind: "failed" });
		expect(readPendingPosition("b1")?.word).toBe(170);
		expect(toast.error).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});

	it("updates the cached library row at once", () => {
		const qc = new QueryClient();
		qc.setQueryData(bookKeys.all, {
			books: [{ id: "b1", wordPosition: 100, lastRead: 1000 }],
			covers: new Map(),
		});
		void writeBookPosition(qc, {
			bookId: "b1",
			seriesId: null,
			word: 180,
			baseRev: 1000,
			contentRev: 1,
		}).outcome;
		const cached = qc.getQueryData<{ books: { wordPosition: number; lastRead: number }[] }>(
			bookKeys.all,
		);
		expect(cached?.books[0].wordPosition).toBe(180);
		expect(cached?.books[0].lastRead).toBeGreaterThan(1000);
	});
});

describe("a position read offline and saved later", () => {
	it("carries the revision and time of the reading, not of the save", async () => {
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word: 150,
			baseRev: 1000,
			contentRev: 1,
			readAt: 3000,
			readStamp: 4000,
		});
		expect(write.stamp).toBe(4000);
		expect(readPendingPosition("b1")).toMatchObject({ word: 150, at: 3000, stamp: 4000 });
		expect(await write.outcome).toEqual({ kind: "written" });
		expect(row()).toMatchObject({ word_position: 150, updated_at: 4000, last_read: 3000 });
	});

	it("still lands above the row it was based on", async () => {
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word: 150,
			baseRev: 1000,
			contentRev: 1,
			readAt: 900,
			readStamp: 900,
		});
		expect(write.stamp).toBe(1001);
		expect(readPendingPosition("b1")?.stamp).toBe(1001);
		expect(await write.outcome).toEqual({ kind: "written" });
		expect(row().updated_at).toBe(1001);
	});
});

describe("own position revisions across a restart", () => {
	const restart = async () => {
		_resetOwnRevisionsForTests();
		await loadOwnRevisions();
	};

	beforeEach(() => {
		raw.exec("DELETE FROM own_position_revisions");
		_resetOwnRevisionsForTests();
	});

	it("are still the device's own, so its older row is never taken for another device's", async () => {
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word: 150,
			baseRev: 1000,
			contentRev: 1,
		});
		await write.outcome;

		await restart();

		expect(isOwnRevision("b1", write.stamp)).toBe(true);
		const decision = decideExternalPosition(
			{ wordPosition: 150, updatedAt: write.stamp },
			{
				seenRev: 1000,
				isOwnRevision: (rev) => isOwnRevision("b1", rev),
				ourWord: 400,
				hasLocalMove: false,
				isRsvpPlaying: false,
				isReadAloudPlaying: false,
				isSkippedForPlaybackSave: false,
			},
		);
		expect(decision).toBe("advance");
	});

	it("keep the newest 32 per book, in memory and stored", async () => {
		for (let rev = 1; rev <= 40; rev++) await recordOwnRevision("b1", rev);
		await recordOwnRevision("b2", 7);

		await restart();

		expect(isOwnRevision("b1", 8)).toBe(false);
		expect(isOwnRevision("b1", 9)).toBe(true);
		expect(isOwnRevision("b1", 40)).toBe(true);
		expect(isOwnRevision("b2", 7)).toBe(true);
		const stored = raw
			.prepare("SELECT count(*) AS n FROM own_position_revisions WHERE book_id = 'b1'")
			.get() as { n: number };
		expect(stored.n).toBe(32);
	});

	it("keep a revision recorded while the stored ones load", async () => {
		await recordOwnRevision("b1", 5);
		_resetOwnRevisionsForTests();
		const load = loadOwnRevisions();
		void recordOwnRevision("b1", 6);
		await load;
		expect(isOwnRevision("b1", 5)).toBe(true);
		expect(isOwnRevision("b1", 6)).toBe(true);
	});
});

describe("a position chosen outside the reader", () => {
	const finishedAt = () =>
		(
			raw.prepare("SELECT finished_at FROM books WHERE id = 'b1'").get() as {
				finished_at: number | null;
			}
		).finished_at;

	it("writes nothing when the row already holds the word", async () => {
		const result = await writeOutsidePosition(new QueryClient(), "b1", 100);
		expect(result).toEqual({ kind: "unchanged" });
		expect(row()).toMatchObject({ word_position: 100, updated_at: 1000, last_read: 1000 });
		expect(sync.scheduleSyncPush).not.toHaveBeenCalled();
	});

	it("goes through the reader's writer: above the row's revision, its own, and sent", async () => {
		const result = await writeOutsidePosition(new QueryClient(), "b1", 300);
		expect(result.kind).toBe("written");
		const stamp = result.kind === "written" ? result.stamp : 0;
		expect(row()).toMatchObject({ word_position: 300, updated_at: stamp });
		expect(stamp).toBeGreaterThan(1000);
		expect(isOwnRevision("b1", stamp)).toBe(true);
		expect(readPendingPosition("b1")).toBeNull();
		expect(sync.scheduleSyncPush).toHaveBeenCalledTimes(1);
	});

	it("lets an open reader follow a device's word instead of taking it for its own save", async () => {
		const result = await writeOutsidePosition(new QueryClient(), "b1", 300, { fromDevice: true });
		const stamp = result.kind === "written" ? result.stamp : 0;
		expect(row()).toMatchObject({ word_position: 300, updated_at: stamp });
		expect(isOwnRevision("b1", stamp)).toBe(false);
		const decision = decideExternalPosition(
			{ wordPosition: 300, updatedAt: stamp },
			{
				seenRev: 1000,
				isOwnRevision: (rev) => isOwnRevision("b1", rev),
				ourWord: 100,
				hasLocalMove: false,
				isRsvpPlaying: false,
				isReadAloudPlaying: false,
				isSkippedForPlaybackSave: false,
			},
		);
		expect(decision).toBe("adopt");
	});

	it("leaves a row of another text revision alone", async () => {
		const spy = vi.spyOn(queries, "getBook").mockResolvedValueOnce({
			...(await queries.getBook("b1")),
			contentRev: 7,
		} as never);
		expect(await writeOutsidePosition(new QueryClient(), "b1", 300)).toEqual({ kind: "stale" });
		expect(row().word_position).toBe(100);
		spy.mockRestore();
	});

	it("does not finish the book on a jump to its last chapter, when told so", async () => {
		await writeOutsidePosition(new QueryClient(), "b1", 999, { stampsFinished: false });
		expect(row().word_position).toBe(999);
		expect(finishedAt()).toBeNull();
	});

	it("I9: a chapter jump stores the chapter's word above the row it read, never finished, and loses to a row written after that read", async () => {
		const jumped = await writeOutsidePosition(new QueryClient(), "b1", 999, {
			stampsFinished: false,
		});
		const stamp = jumped.kind === "written" ? jumped.stamp : 0;
		expect(row()).toMatchObject({ word_position: 999, updated_at: stamp });
		expect(stamp).toBeGreaterThan(1000);
		expect(finishedAt()).toBeNull();

		const read = await queries.getBook("b1");
		raw.exec(`UPDATE books SET word_position = 400, updated_at = ${stamp + 1} WHERE id = 'b1'`);
		const spy = vi.spyOn(queries, "getBook").mockResolvedValueOnce(read as never);
		expect(
			await writeOutsidePosition(new QueryClient(), "b1", 50, { stampsFinished: false }),
		).toEqual({ kind: "stale" });
		expect(row().word_position).toBe(400);
		spy.mockRestore();
	});

	it("finishes the book when a device read to its end", async () => {
		await writeOutsidePosition(new QueryClient(), "b1", 999);
		expect(finishedAt()).not.toBeNull();
	});

	it("reports a missing book", async () => {
		expect(await writeOutsidePosition(new QueryClient(), "nope", 5)).toEqual({ kind: "missing" });
	});
});

describe("a save of a tab whose library another tab claimed", () => {
	const saveAsTheClaimClosesTheDb = async (word: number) => {
		const spy = vi
			.spyOn(queries, "writeReaderPosition")
			.mockRejectedValueOnce(new Error("database closed"));
		const write = writeBookPosition(new QueryClient(), {
			bookId: "b1",
			seriesId: null,
			word,
			baseRev: 1000,
			contentRev: 1,
		});
		expect(await write.outcome).toEqual({ kind: "failed" });
		spy.mockRestore();
		return write.stamp;
	};

	it("N19c: survives as a pending entry that the claiming tab's start writes over the row it read", async () => {
		const stamp = await saveAsTheClaimClosesTheDb(400);
		expect(readPendingPosition("b1")?.word).toBe(400);

		await reconcilePendingPositions();

		expect(row()).toMatchObject({ word_position: 400, updated_at: stamp });
		expect(readPendingPosition("b1")).toBeNull();
	});

	it("N19c: loses to a row the claiming tab wrote after that save, and is cleared", async () => {
		const stamp = await saveAsTheClaimClosesTheDb(400);
		raw.exec(`UPDATE books SET word_position = 650, updated_at = ${stamp + 1} WHERE id = 'b1'`);

		await reconcilePendingPositions();

		expect(row()).toMatchObject({ word_position: 650, updated_at: stamp + 1 });
		expect(readPendingPosition("b1")).toBeNull();
	});
});

describe("requestSyncPush", () => {
	it("debounces by default and pushes at once when asked", () => {
		requestSyncPush();
		requestSyncPush(0);
		expect(sync.scheduleSyncPush.mock.calls).toEqual([[5000], [0]]);
	});
});
