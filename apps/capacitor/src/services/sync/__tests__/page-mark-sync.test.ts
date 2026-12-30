// @vitest-environment node
import { PAGE_MARKS_BATCH_MAX, type SyncPageMark, type SyncPageMarksPage } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import type { PageMarkSyncRow } from "../../db/schema";
import { onMarksChanged } from "../../page-marks/marks-changed";
import type { FetchPageMarksPage, PostPageMarks } from "../page-mark-sync";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
const store = new Map<string, string>();
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			store.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			store.delete(key);
		},
	},
}));
afterAll(close);

const sync = await import("../page-mark-sync");
const marks = await import("../../db/queries/page-marks");

const PULLED_KEY = "sync_page_marks_pulled_at";
const BOOK = "deadbeef";

function mark(over: Partial<SyncPageMark> = {}): SyncPageMark {
	return {
		markId: "aaaaaaaaaaaaaaa1",
		bookId: BOOK,
		page: 2,
		kind: "pen",
		color: "yellow",
		width: "medium",
		geom: { pts: [10, 20, 30, 40] },
		text: null,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...over,
	} as SyncPageMark;
}

const row = (over: Partial<SyncPageMark> = {}, pushedAt: number | null = null): PageMarkSyncRow =>
	sync.pageMarkFromSync(mark(over), pushedAt);

const all = () =>
	raw.prepare("SELECT id, geom, deleted, updated_at, pushed_at FROM page_marks ORDER BY id").all();

function insertBook(id: string, deleted = false) {
	raw
		.prepare(
			"INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES (?, ?, 'cbz', 1, 0, 0, 0, 0, ?)",
		)
		.run(id, id, deleted ? 1 : 0);
}

beforeEach(() => {
	raw.exec("DELETE FROM page_marks; DELETE FROM books;");
	store.clear();
	insertBook(BOOK);
});

describe("page marks between devices (LESE-297.3)", () => {
	it("sends a stored mark in its sync shape, and none whose shape no longer parses", () => {
		expect(sync.pageMarkToSync(row())).toEqual(mark());
		expect(sync.pageMarkToSync({ ...row(), geom: "not json" })).toBeNull();
		expect(sync.pageMarkToSync({ ...row(), geom: '{"pts":[1]}' })).toBeNull();
	});

	describe("merging another device's marks", () => {
		const local = (...rows: PageMarkSyncRow[]) => new Map(rows.map((r) => [r.id, r]));

		it("keeps both devices' new marks", () => {
			const here = row({ markId: "aaaaaaaaaaaaaaa1" });
			const theirs = mark({ markId: "aaaaaaaaaaaaaaa2" });
			expect(sync.mergePulledPageMarks(local(here), [theirs], new Set())).toEqual({
				put: [sync.pageMarkFromSync(theirs, theirs.updatedAt)],
				remove: [],
			});
		});

		it("lets the later change win, either way", () => {
			const newer = mark({ color: "pink", updatedAt: 3_000 });
			expect(
				sync.mergePulledPageMarks(local(row({ updatedAt: 2_000 })), [newer], new Set()).put,
			).toEqual([sync.pageMarkFromSync(newer, 3_000)]);
			expect(
				sync.mergePulledPageMarks(local(row({ updatedAt: 4_000 })), [newer], new Set()).put,
			).toEqual([]);
			expect(
				sync.mergePulledPageMarks(local(row({ updatedAt: 3_000 })), [newer], new Set()).put,
			).toEqual([]);
		});

		it("keeps a deletion deleted, from either side, however new the other change", () => {
			const erasedThere = mark({ deleted: true, updatedAt: 2_000 });
			expect(
				sync.mergePulledPageMarks(local(row({ updatedAt: 9_000 })), [erasedThere], new Set()),
			).toEqual({ put: [], remove: [erasedThere.markId] });
			const erasedHere = row({ deleted: true, updatedAt: 2_000 });
			expect(
				sync.mergePulledPageMarks(local(erasedHere), [mark({ updatedAt: 9_000 })], new Set()).put,
			).toEqual([]);
			expect(sync.mergePulledPageMarks(local(), [erasedThere], new Set())).toEqual({
				put: [],
				remove: [],
			});
		});

		it("leaves out marks of a book deleted here", () => {
			expect(sync.mergePulledPageMarks(local(), [mark()], new Set([BOOK])).put).toEqual([]);
		});
	});

	describe("pulling", () => {
		const page = (over: Partial<SyncPageMarksPage> = {}): SyncPageMarksPage => ({
			marks: [],
			asOf: 5_000,
			...over,
		});

		it("takes in every page, then keeps the first page's time as the watermark", async () => {
			const fetchPage = vi
				.fn<FetchPageMarksPage>()
				.mockResolvedValueOnce(page({ marks: [mark()], next: "1000:aaaaaaaaaaaaaaa1" }))
				.mockResolvedValueOnce(
					page({ marks: [mark({ markId: "aaaaaaaaaaaaaaa2" })], asOf: 6_000 }),
				);
			expect(await sync.pullPageMarks(fetchPage)).toBe(true);
			expect(fetchPage.mock.calls).toEqual([
				[null, null],
				[null, "1000:aaaaaaaaaaaaaaa1"],
			]);
			expect(all()).toMatchObject([
				{ id: "aaaaaaaaaaaaaaa1", pushed_at: 1_000 },
				{ id: "aaaaaaaaaaaaaaa2", pushed_at: 1_000 },
			]);
			expect(store.get(PULLED_KEY)).toBe("5000");

			const next = vi.fn<FetchPageMarksPage>().mockResolvedValue(page({ asOf: 7_000 }));
			expect(await sync.pullPageMarks(next)).toBe(false);
			expect(next).toHaveBeenCalledWith(5_000, null);
			await sync.pullPageMarks(next, true);
			expect(next).toHaveBeenLastCalledWith(null, null);
		});

		it("a pull cut short keeps the old watermark, so the next one starts over", async () => {
			store.set(PULLED_KEY, "4000");
			const fetchPage = vi
				.fn<FetchPageMarksPage>()
				.mockResolvedValueOnce(page({ marks: [mark()], next: "1000:aaaaaaaaaaaaaaa1" }))
				.mockRejectedValueOnce(new Error("offline"));
			await expect(sync.pullPageMarks(fetchPage)).rejects.toThrow("offline");
			expect(store.get(PULLED_KEY)).toBe("4000");
		});

		it("keeps black, red and a later release's colour as sent, both ways (LESE-439.2)", async () => {
			const sent = ["black", "red", "teal"].map((color, i) =>
				mark({ markId: `aaaaaaaaaaaaaaa${i}`, color }),
			);
			await sync.pullPageMarks(async () => page({ marks: sent }));
			raw.exec("UPDATE page_marks SET pushed_at = NULL");
			const post = vi.fn<PostPageMarks>(async () => ({ held: [], dropped: 0 }));
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(post.mock.calls[0]?.[0]).toEqual(sent);
		});

		it("drops malformed and oversized marks and loads the rest", async () => {
			const junk = [
				mark({ markId: "aaaaaaaaaaaaaaa2", geom: { pts: Array(4_002).fill(1) } }),
				mark({ markId: "aaaaaaaaaaaaaaa3", geom: { pts: [1, 2, 10_001, 4] } }),
				{ ...mark({ markId: "aaaaaaaaaaaaaaa4" }), kind: "text", text: "x".repeat(501) },
				mark({ markId: "aaaaaaaaaaaaaaa5", color: "url(#x)" }),
				{ ...mark(), markId: "'; DROP TABLE page_marks; --" },
				null,
			];
			await sync.pullPageMarks(async () =>
				page({ marks: [mark(), ...junk] as unknown as SyncPageMark[] }),
			);
			expect(all().map((r) => (r as { id: string }).id)).toEqual(["aaaaaaaaaaaaaaa1"]);
		});

		it("removes a mark deleted on another device and keeps one erased here erased", async () => {
			await marks.putPageMarks([
				row({ markId: "aaaaaaaaaaaaaaa1" }, 1_000),
				row({ markId: "aaaaaaaaaaaaaaa2", deleted: true, updatedAt: 2_000 }),
			]);
			await sync.pullPageMarks(async () =>
				page({
					marks: [
						mark({ markId: "aaaaaaaaaaaaaaa1", deleted: true, updatedAt: 1_500 }),
						mark({ markId: "aaaaaaaaaaaaaaa2", updatedAt: 9_000 }),
					],
				}),
			);
			expect(all()).toEqual([
				{
					id: "aaaaaaaaaaaaaaa2",
					geom: expect.any(String),
					deleted: 1,
					updated_at: 2_000,
					pushed_at: null,
				},
			]);
		});

		it("leaves out marks of a book deleted here", async () => {
			insertBook("0000dead", true);
			await sync.pullPageMarks(async () => page({ marks: [mark({ bookId: "0000dead" })] }));
			expect(all()).toEqual([]);
		});

		it("tells the open book of what it wrote, and nothing when it wrote nothing (LESE-439.3 ac-4)", async () => {
			const heard = vi.fn();
			const stop = onMarksChanged(heard);
			await sync.pullPageMarks(async () => page());
			expect(heard).not.toHaveBeenCalled();
			await sync.pullPageMarks(async () => page({ marks: [mark()] }));
			expect(heard).toHaveBeenCalledTimes(1);
			stop();
		});

		it("tells the open book of a restore that wrote drawings, not of one that wrote none", async () => {
			const heard = vi.fn();
			const stop = onMarksChanged(heard);
			await sync.restorePageMarks([mark()], new Set());
			expect(heard).not.toHaveBeenCalled();
			await sync.restorePageMarks([mark()], new Set([BOOK]));
			expect(heard).toHaveBeenCalledTimes(1);
			stop();
		});

		it("stops when the server repeats its cursor", async () => {
			const fetchPage = vi
				.fn<FetchPageMarksPage>()
				.mockResolvedValue(page({ next: "1000:aaaaaaaaaaaaaaa1" }));
			await sync.pullPageMarks(fetchPage);
			expect(fetchPage).toHaveBeenCalledTimes(2);
		});
	});

	describe("pushing", () => {
		it("sends only marks changed since the server took them, of the books this push carried", async () => {
			insertBook("0000beef");
			await marks.putPageMarks([
				row({ markId: "aaaaaaaaaaaaaaa1" }),
				row({ markId: "aaaaaaaaaaaaaaa2" }, 1_000),
				row({ markId: "aaaaaaaaaaaaaaa3", updatedAt: 2_000 }, 1_000),
				row({ markId: "aaaaaaaaaaaaaaa4", deleted: true, updatedAt: 2_000 }, 1_000),
				row({ markId: "aaaaaaaaaaaaaaa5", bookId: "0000beef" }),
			]);
			const post = vi.fn<PostPageMarks>(async () => ({ held: [], dropped: 0 }));
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(post.mock.calls[0]?.[0].map((m) => m.markId)).toEqual([
				"aaaaaaaaaaaaaaa1",
				"aaaaaaaaaaaaaaa3",
				"aaaaaaaaaaaaaaa4",
			]);
			expect(post.mock.calls[0]?.[0][2]).toMatchObject({ deleted: true });
			post.mockClear();
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(post).not.toHaveBeenCalled();
		});

		it("sends a mark the server held back again, and one changed during the push", async () => {
			await marks.putPageMarks([
				row({ markId: "aaaaaaaaaaaaaaa1" }),
				row({ markId: "aaaaaaaaaaaaaaa2" }),
			]);
			const post = vi.fn<PostPageMarks>(async () => {
				await marks.updatePageMark({ ...row({ markId: "aaaaaaaaaaaaaaa2", updatedAt: 1_500 }) });
				return { held: ["aaaaaaaaaaaaaaa1"], dropped: 0 };
			});
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(all()).toMatchObject([
				{ id: "aaaaaaaaaaaaaaa1", pushed_at: null },
				{ id: "aaaaaaaaaaaaaaa2", updated_at: 1_500, pushed_at: null },
			]);
		});

		it("keeps a mark too malformed to send local, without sending it each push", async () => {
			raw.exec(
				"INSERT INTO page_marks (id, book_id, page, kind, color, width, geom, deleted, created_at, updated_at) VALUES ('aaaaaaaaaaaaaaa9', 'deadbeef', 0, 'pen', 'yellow', 'thin', 'nope', 0, 1, 1)",
			);
			const post = vi.fn<PostPageMarks>(async () => ({ held: [], dropped: 0 }));
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(post).not.toHaveBeenCalled();
			expect(all()).toMatchObject([{ id: "aaaaaaaaaaaaaaa9", pushed_at: 1 }]);
		});

		it("sends an erase and an edit made here on a clock behind the drawing device's", async () => {
			await marks.putPageMarks([
				row({ markId: "aaaaaaaaaaaaaaa1", updatedAt: 10_000 }, 10_000),
				row({ markId: "aaaaaaaaaaaaaaa2", updatedAt: 10_000 }, 10_000),
			]);
			await marks.setPageMarksDeleted(["aaaaaaaaaaaaaaa1"], true, 9_000);
			await marks.updatePageMark(
				row({ markId: "aaaaaaaaaaaaaaa2", color: "pink", updatedAt: 9_000 }),
			);
			const post = vi.fn<PostPageMarks>(async () => ({ held: [], dropped: 0 }));
			await sync.pushPageMarks(post, new Set([BOOK]));
			expect(post.mock.calls[0]?.[0]).toMatchObject([
				{ markId: "aaaaaaaaaaaaaaa1", deleted: true },
				{ markId: "aaaaaaaaaaaaaaa2", color: "pink" },
			]);
			expect(all(), "an edit is stamped past the version it changes").toMatchObject([
				{ pushed_at: 9_000 },
				{ pushed_at: 10_001 },
			]);
		});

		it("a push cut short after one batch keeps that batch sent and the rest pending", async () => {
			await marks.putPageMarks(
				Array.from({ length: PAGE_MARKS_BATCH_MAX + 1 }, (_, i) =>
					row({ markId: i.toString(16).padStart(16, "0"), updatedAt: 1_000 + i }),
				),
			);
			const post = vi
				.fn<PostPageMarks>()
				.mockResolvedValueOnce({ held: [], dropped: 0 })
				.mockRejectedValueOnce(new Error("offline"));
			await expect(sync.pushPageMarks(post, new Set([BOOK]))).rejects.toThrow("offline");
			const pending = raw.prepare("SELECT id FROM page_marks WHERE pushed_at IS NULL").all();
			expect(pending).toEqual([{ id: PAGE_MARKS_BATCH_MAX.toString(16).padStart(16, "0") }]);
		});

		it("a failed push leaves every mark to send again", async () => {
			await marks.putPageMarks([row()]);
			await expect(
				sync.pushPageMarks(
					async () => {
						throw new Error("offline");
					},
					new Set([BOOK]),
				),
			).rejects.toThrow("offline");
			expect(all()).toMatchObject([{ pushed_at: null }]);
		});

		it("splits a push at the server's row and weight caps", () => {
			const many = Array.from({ length: PAGE_MARKS_BATCH_MAX + 1 }, () => mark());
			expect(sync.pageMarkBatches(many).map((b) => b.length)).toEqual([PAGE_MARKS_BATCH_MAX, 1]);
			const heavy = mark({ geom: { pts: Array(4_000).fill(10_000) } });
			const perBatch = Math.floor(2_000_000 / JSON.stringify(heavy.geom).length);
			expect(sync.pageMarkBatches(Array(perBatch + 1).fill(heavy)).map((b) => b.length)).toEqual([
				perBatch,
				1,
			]);
		});
	});

	it("another account gets every mark again, and is asked for every one of its own", async () => {
		await marks.putPageMarks([row({}, 1_000)]);
		store.set(PULLED_KEY, "5000");
		await sync.forgetPageMarkSync();
		expect(store.has(PULLED_KEY)).toBe(false);
		const post = vi.fn<PostPageMarks>(async () => ({ held: [], dropped: 0 }));
		await sync.pushPageMarks(post, new Set([BOOK]));
		expect(post).toHaveBeenCalledTimes(1);
		post.mockClear();
		await sync.pushPageMarks(post, new Set([BOOK]));
		expect(post).not.toHaveBeenCalled();
	});
});
