// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "../schema";
import { applyMigration, createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => {
		raw.exec("BEGIN");
		try {
			const result = await fn(db);
			raw.exec("COMMIT");
			return result;
		} catch (err) {
			raw.exec("ROLLBACK");
			throw err;
		}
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
		await marks.addPageMarks([row("m2", "aaaaaaaa", 3, 20)]);
		await marks.addPageMarks([row("m1", "aaaaaaaa", 0, 10)]);
		await marks.addPageMarks([row("m3", "aaaaaaaa", 0, 30)]);
		await marks.addPageMarks([row("x1", "bbbbbbbb", 0, 5)]);
		await marks.setPageMarksDeleted(["m3"], true, 40);
		expect((await marks.getPageMarksByBook("aaaaaaaa")).map((mark) => mark.id)).toEqual([
			"m1",
			"m2",
		]);
		await marks.setPageMarksDeleted(["m3"], false, 50);
		const back = await marks.getPageMarksByBook("aaaaaaaa");
		expect(back.map((mark) => mark.id)).toEqual(["m1", "m2", "m3"]);
		expect(back[2]).toMatchObject({ geom: '{"pts":[1,2,3,4]}', updatedAt: 50, deleted: false });
	});

	it("adds or deletes all of a full page's marks, or none when one of them fails (LESE-439.4)", async () => {
		const rows = Array.from({ length: 600 }, (_, i) => row(`m${i}`, "aaaaaaaa", 0, i));
		const live = async () => (await marks.getPageMarksByBook("aaaaaaaa")).length;
		raw.exec(
			"CREATE TRIGGER full BEFORE INSERT ON page_marks WHEN NEW.id = 'm599' BEGIN SELECT RAISE(ABORT, 'full'); END; CREATE TRIGGER busy BEFORE UPDATE ON page_marks WHEN NEW.id = 'm599' BEGIN SELECT RAISE(ABORT, 'busy'); END",
		);
		await expect(marks.addPageMarks(rows)).rejects.toThrow();
		expect(await live()).toBe(0);
		raw.exec("DROP TRIGGER full");
		await marks.addPageMarks(rows);
		const ids = rows.map((mark) => mark.id);
		await expect(marks.setPageMarksDeleted(ids, true, 900)).rejects.toThrow();
		expect(await live()).toBe(600);
		raw.exec("DROP TRIGGER busy");
		await marks.setPageMarksDeleted(ids, true, 900);
		expect(await live()).toBe(0);
		expect(await marks.getUnpushedPageMarks()).toHaveLength(600);
	});

	it("an edit never revives a mark deleted meanwhile, and says so (LESE-439.3 ac-5)", async () => {
		await marks.addPageMarks([row("m1", "aaaaaaaa", 0, 10)]);
		expect(
			await marks.updatePageMark({ ...row("m1", "aaaaaaaa", 0, 10), color: "red", updatedAt: 20 }),
		).toBe(true);
		await marks.setPageMarksDeleted(["m1"], true, 30);
		expect(
			await marks.updatePageMark({ ...row("m1", "aaaaaaaa", 0, 10), color: "pink", updatedAt: 40 }),
		).toBe(false);
		expect(await marks.getPageMarksByBook("aaaaaaaa")).toEqual([]);
	});

	it.each([
		["deleting", deleteBook],
		["hard deleting", hardDeleteBook],
	])("%s a book takes its marks along and leaves other books' alone", async (_, remove) => {
		await marks.addPageMarks([row("m1", "aaaaaaaa", 0, 10)]);
		await marks.addPageMarks([row("x1", "bbbbbbbb", 0, 5)]);
		await remove("aaaaaaaa");
		expect(raw.prepare("SELECT id FROM page_marks").all()).toEqual([{ id: "x1" }]);
	});

	it("puts a pulled mark over an older one, never over a fresher change or an erase made meanwhile", async () => {
		await marks.addPageMarks([row("old", "aaaaaaaa", 0, 10)]);
		await marks.addPageMarks([row("fresh", "aaaaaaaa", 0, 10)]);
		await marks.addPageMarks([row("gone", "aaaaaaaa", 0, 10)]);
		await marks.updatePageMark({
			...row("fresh", "aaaaaaaa", 0, 10),
			color: "pink",
			updatedAt: 90,
		});
		await marks.setPageMarksDeleted(["gone"], true, 30);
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
