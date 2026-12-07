// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
const mirror = vi.hoisted(() => ({
	entries: {} as Record<string, unknown>,
	clears: [] as { bookId: string; atMost?: number }[],
}));
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../position-mirror", () => ({
	mirrorPosition: (bookId: string, entry: unknown) => {
		mirror.entries[bookId] = entry;
	},
	clearMirroredPosition: (bookId: string, atMost?: number) => {
		mirror.clears.push({ bookId, atMost });
		const entry = mirror.entries[bookId] as { at: number } | undefined;
		if (entry && (atMost === undefined || entry.at <= atMost)) delete mirror.entries[bookId];
	},
	readMirroredPositions: async () => ({ ...mirror.entries }),
}));
const own = vi.hoisted(() => ({ revisions: [] as [string, number][] }));
vi.mock("../../position-revisions", () => ({
	recordOwnRevision: async (bookId: string, rev: number) => {
		own.revisions.push([bookId, rev]);
	},
}));
afterAll(close);

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (key: string) => store.get(key) ?? null,
	setItem: (key: string, value: string) => store.set(key, value),
	removeItem: (key: string) => store.delete(key),
	key: (i: number) => [...store.keys()][i] ?? null,
	get length() {
		return store.size;
	},
});

const { pendingPositionKey, restoreMirroredPositions } = await import("../../pending-position");
const { reconcilePendingPositions } = await import("../reconcile-positions");
const { deleteBook, hardDeleteBook } = await import("../queries/books");
const { deleteSeries } = await import("../queries/series");

const row = (id = "b1") =>
	raw.prepare("SELECT word_position, updated_at, last_read FROM books WHERE id = ?").get(id) as {
		word_position: number;
		updated_at: number;
		last_read: number;
	};
const pending = (id = "b1") => store.get(pendingPositionKey(id)) ?? null;
const putPending = (id: string, entry: object) =>
	store.set(pendingPositionKey(id), JSON.stringify(entry));

function insertBook(id: string, seriesId: string | null = null) {
	raw
		.prepare(
			`INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted, updated_at, metadata_updated_at, last_read, series_id)
			 VALUES (?, 'Book', 'epub', 1, 100, 1000, 0, 500, 0, 1000, 1000, 1000, ?)`,
		)
		.run(id, seriesId);
}

beforeEach(() => {
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM series");
	store.clear();
	mirror.entries = {};
	mirror.clears = [];
	own.revisions = [];
	insertBook("b1");
});

describe("app-start reconcile", () => {
	it("L19: a start writes the newer word a book not opened yet kept, before any reader opens", async () => {
		mirror.entries.b1 = { word: 400, at: 3000, rev: 1, stamp: 3000 };
		await restoreMirroredPositions();
		await reconcilePendingPositions();
		expect(row()).toEqual({ word_position: 400, updated_at: 3000, last_read: 3000 });
		expect(own.revisions).toEqual([["b1", 3000]]);
		expect(pending()).toBeNull();
		expect(mirror.entries.b1).toBeUndefined();
	});

	it("L19: the mirror never brings back a word older than the row holds", async () => {
		raw.prepare("UPDATE books SET word_position = 900, updated_at = 5000, last_read = 5000").run();
		mirror.entries.b1 = { word: 400, at: 3000, rev: 1, stamp: 3000 };
		await restoreMirroredPositions();
		await reconcilePendingPositions();
		expect(row()).toEqual({ word_position: 900, updated_at: 5000, last_read: 5000 });
		expect(pending()).toBeNull();
		await restoreMirroredPositions();
		expect(pending()).toBeNull();
	});

	it("L19: an entry from before position revisions counts by its reading time", async () => {
		putPending("b1", { word: 400, at: 900, rev: 1 });
		insertBook("b2");
		putPending("b2", { word: 300, at: 4000, rev: 1 });
		await reconcilePendingPositions();
		expect(row("b1").word_position).toBe(100);
		expect(row("b2")).toMatchObject({ word_position: 300, last_read: 4000 });
		expect(row("b2").updated_at).toBeGreaterThan(1000);
		expect(pending("b1")).toBeNull();
		expect(pending("b2")).toBeNull();
	});

	it("L19: an entry of another text or past the book's end is never written", async () => {
		putPending("b1", { word: 400, at: 3000, rev: 7, stamp: 3000 });
		insertBook("b2");
		putPending("b2", { word: 5000, at: 3000, rev: 1, stamp: 3000 });
		await reconcilePendingPositions();
		expect(row("b1").word_position).toBe(100);
		expect(row("b2").word_position).toBe(100);
		expect(pending("b1")).toBeNull();
		expect(pending("b2")).toBeNull();
	});

	it("L19d: a write that fails keeps the entry for the next start", async () => {
		putPending("b1", { word: 400, at: 3000, rev: 1, stamp: 3000 });
		raw.exec(
			"CREATE TRIGGER fail_position BEFORE UPDATE ON books BEGIN SELECT RAISE(ABORT, 'wedged'); END",
		);
		try {
			await reconcilePendingPositions();
		} finally {
			raw.exec("DROP TRIGGER fail_position");
		}
		expect(row().word_position).toBe(100);
		expect(JSON.parse(pending() ?? "null")).toMatchObject({ word: 400 });
	});

	it("L19d: a reconcile that hangs lets the start go on after its time box and keeps the entries", async () => {
		vi.useFakeTimers();
		try {
			putPending("b1", { word: 400, at: 3000, rev: 1, stamp: 3000 });
			let finished = false;
			const done = reconcilePendingPositions({ read: () => new Promise(() => {}) }).then(() => {
				finished = true;
			});
			await vi.advanceTimersByTimeAsync(7999);
			expect(finished).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			await done;
			expect(JSON.parse(pending() ?? "null")).toMatchObject({ word: 400 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("L19c: a start clears the entry of a deleted or a gone book", async () => {
		raw.prepare("UPDATE books SET deleted = 1").run();
		putPending("b1", { word: 400, at: 3000, rev: 1, stamp: 3000 });
		putPending("gone", { word: 50, at: 3000, rev: 1, stamp: 3000 });
		mirror.entries.gone = { word: 50, at: 3000, rev: 1, stamp: 3000 };
		await reconcilePendingPositions();
		expect(row().word_position).toBe(100);
		expect(pending("b1")).toBeNull();
		expect(pending("gone")).toBeNull();
		expect(mirror.entries.gone).toBeUndefined();
	});
});

describe("deleting a book", () => {
	const keep = (id: string) => {
		putPending(id, { word: 400, at: 3000, rev: 1, stamp: 3000 });
		mirror.entries[id] = { word: 400, at: 3000, rev: 1, stamp: 3000 };
	};

	it("L19c: a delete clears the book's pending and mirrored position", async () => {
		keep("b1");
		await deleteBook("b1");
		expect(pending("b1")).toBeNull();
		expect(mirror.entries.b1).toBeUndefined();
	});

	it("L19c: a hard delete clears the book's pending and mirrored position", async () => {
		keep("b1");
		await hardDeleteBook("b1");
		expect(pending("b1")).toBeNull();
		expect(mirror.entries.b1).toBeUndefined();
	});

	it("L19c: deleting a series clears its chapters' pending and mirrored positions", async () => {
		raw
			.prepare(
				"INSERT INTO series (id, title, source_url, toc_url, provider, created_at, updated_at, deleted) VALUES ('s1', 'S', 'u', 't', 'rss', 1, 1, 0)",
			)
			.run();
		insertBook("c1", "s1");
		keep("c1");
		keep("b1");
		await deleteSeries("s1");
		expect(pending("c1")).toBeNull();
		expect(mirror.entries.c1).toBeUndefined();
		expect(pending("b1")).not.toBeNull();
	});
});
