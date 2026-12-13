// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "../schema";
import { applyMigration, createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("@capacitor/preferences", () => ({
	Preferences: { get: async () => ({ value: null }), set: async () => {} },
}));
vi.mock("../../sync", () => ({ scheduleSyncPush: () => {} }));
afterAll(close);

const marks = await import("../queries/page-marks");
const { deleteBook, hardDeleteBook } = await import("../queries/books");

function insertBook(id: string) {
	raw
		.prepare(
			"INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES (?, ?, 'cbz', 1, 0, 0, 0, 0, 0)",
		)
		.run(id, id);
}

const row = (id: string, bookId: string, page: number, createdAt: number): PageMarkRow => ({
	id,
	bookId,
	page,
	kind: "pen",
	color: "yellow",
	width: "medium",
	geom: JSON.stringify({ pts: [1, 2, 3, 4] }),
	text: null,
	deleted: false,
	createdAt,
	updatedAt: createdAt,
});

beforeEach(() => {
	raw.exec("DELETE FROM page_marks; DELETE FROM books;");
	insertBook("aaaaaaaa");
	insertBook("bbbbbbbb");
});

describe("page mark queries", () => {
	it("lists a book's live marks oldest first, without other books' or undone ones", async () => {
		await marks.addPageMark(row("m2", "aaaaaaaa", 3, 20));
		await marks.addPageMark(row("m1", "aaaaaaaa", 0, 10));
		await marks.addPageMark(row("m3", "aaaaaaaa", 0, 30));
		await marks.addPageMark(row("x1", "bbbbbbbb", 0, 5));
		await marks.setPageMarkDeleted("m3", true, 40);
		expect((await marks.getPageMarksByBook("aaaaaaaa")).map((mark) => mark.id)).toEqual([
			"m1",
			"m2",
		]);
		await marks.setPageMarkDeleted("m3", false, 50);
		const back = await marks.getPageMarksByBook("aaaaaaaa");
		expect(back.map((mark) => mark.id)).toEqual(["m1", "m2", "m3"]);
		expect(back[2]).toMatchObject({ geom: '{"pts":[1,2,3,4]}', updatedAt: 50, deleted: false });
	});

	it.each([
		["deleting", deleteBook],
		["hard deleting", hardDeleteBook],
	])("%s a book takes its marks along and leaves other books' alone", async (_, remove) => {
		await marks.addPageMark(row("m1", "aaaaaaaa", 0, 10));
		await marks.addPageMark(row("x1", "bbbbbbbb", 0, 5));
		await remove("aaaaaaaa");
		expect(raw.prepare("SELECT id FROM page_marks").all()).toEqual([{ id: "x1" }]);
	});

	it("puts a pulled mark over an older one, never over a fresher change or an erase made meanwhile", async () => {
		await marks.addPageMark(row("old", "aaaaaaaa", 0, 10));
		await marks.addPageMark(row("fresh", "aaaaaaaa", 0, 10));
		await marks.addPageMark(row("gone", "aaaaaaaa", 0, 10));
		await marks.updatePageMark({
			...row("fresh", "aaaaaaaa", 0, 10),
			color: "pink",
			updatedAt: 90,
		});
		await marks.setPageMarkDeleted("gone", true, 30);
		const pulled = (id: string) => ({ ...row(id, "aaaaaaaa", 7, 10), updatedAt: 50, pushedAt: 50 });
		await marks.putPageMarks([pulled("old"), pulled("fresh"), pulled("gone"), pulled("new")]);
		const byId = Object.fromEntries(
			(
				raw.prepare("SELECT id, page, color, deleted, pushed_at FROM page_marks").all() as {
					id: string;
					page: number;
					color: string;
					deleted: number;
					pushed_at: number | null;
				}[]
			).map((r) => [r.id, r]),
		);
		expect(byId.old).toMatchObject({ page: 7, pushed_at: 50 });
		expect(byId.new).toMatchObject({ page: 7, pushed_at: 50 });
		expect(byId.fresh).toMatchObject({ page: 0, color: "pink", pushed_at: null });
		expect(byId.gone).toMatchObject({ deleted: 1, pushed_at: null });
	});
});

describe("migration 0107 on data of the previous shape", () => {
	it("adds an empty page_marks table and leaves the books alone", () => {
		const old = createTestDb({ stopBefore: "0107_page_marks" });
		try {
			old.raw.exec(
				"INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES ('cccccccc', 'c', 'pdf', 1, 7, 9, 0, 0, 0)",
			);
			const before = old.raw.prepare("SELECT * FROM books").all();
			applyMigration(old.raw, "0107_page_marks");
			expect(old.raw.prepare("SELECT * FROM books").all()).toEqual(before);
			expect(old.raw.prepare("SELECT COUNT(*) AS n FROM page_marks").get()).toEqual({ n: 0 });
			old.raw.exec(
				"INSERT INTO page_marks (id, book_id, page, kind, color, width, geom, created_at, updated_at) VALUES ('m', 'cccccccc', 0, 'pen', 'blue', 'thin', '{}', 1, 1)",
			);
			expect(old.raw.prepare("SELECT deleted, text FROM page_marks").get()).toEqual({
				deleted: 0,
				text: null,
			});
		} finally {
			old.close();
		}
	});
});
