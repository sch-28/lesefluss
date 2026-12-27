// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { searchLibrary, KIND_LIMIT } = await import("../library-search");

function insertBook(id: string, title: string, opts: { author?: string; deleted?: boolean } = {}) {
	raw
		.prepare(
			"INSERT INTO books (id, title, author, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES (?, ?, ?, 'txt', 1, 0, 1000, 0, 0, ?)",
		)
		.run(id, title, opts.author ?? null, opts.deleted ? 1 : 0);
}

function insertHighlight(id: string, bookId: string, text: string | null, note: string | null) {
	raw
		.prepare(
			"INSERT INTO highlights (id, book_id, start_word, end_word, text, note, created_at, updated_at) VALUES (?, ?, 42, 44, ?, ?, 1, 1)",
		)
		.run(id, bookId, text, note);
}

function insertBookmark(id: string, bookId: string, label: string, deleted = false) {
	raw
		.prepare(
			"INSERT INTO bookmarks (id, book_id, word, label, deleted, created_at, updated_at) VALUES (?, ?, 7, ?, ?, 1, 1)",
		)
		.run(id, bookId, label, deleted ? 1 : 0);
}

function insertEntry(id: string, bookId: string | null, label: string, notes: string | null) {
	raw
		.prepare(
			"INSERT INTO glossary_entries (id, book_id, label, notes, color, created_at, updated_at) VALUES (?, ?, ?, ?, '#fff', 1, 1)",
		)
		.run(id, bookId, label, notes);
}

const ids = async (query: string) =>
	Object.fromEntries((await searchLibrary(query)).map((g) => [g.kind, g.items.map((r) => r.id)]));

beforeEach(() => {
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM glossary_entries; DELETE FROM books;",
	);
	insertBook("b1", "The Dune Saga", { author: "Frank Herbert" });
	insertBook("b2", "Gone", { deleted: true });
});

describe("searchLibrary", () => {
	it("finds books, highlights and notes, bookmarks and glossary entries, grouped by kind", async () => {
		insertHighlight("h1", "b1", "the spice must flow", null);
		insertHighlight("h2", "b1", "fear is the mind-killer", "about spice too");
		insertBookmark("m1", "b1", "Spice harvest");
		insertEntry("g1", null, "Spice", "melange");
		insertEntry("g2", "b1", "Arrakis", "the spice planet");
		const groups = await searchLibrary("spice");
		expect(groups.map((g) => [g.kind, g.count])).toEqual([
			["highlight", 2],
			["bookmark", 1],
			["glossary", 2],
		]);
		const h2 = groups[0]?.items.find((r) => r.id === "h2");
		expect(h2).toMatchObject({ bookId: "b1", bookTitle: "The Dune Saga", word: 42 });
		expect(h2?.sub?.text).toBe("about spice too");
		expect(h2?.sub?.matches).toEqual([[6, 11]]);
		const global = groups[2]?.items.find((r) => r.id === "g1");
		expect(global).toMatchObject({ bookId: null, bookTitle: null, word: null });
		expect(global?.glossaryEntry).toMatchObject({ id: "g1", bookId: null, notes: "melange" });
		expect(await ids("herbert")).toEqual({ book: ["b1"] });
	});

	it("leaves out deleted bookmarks and everything of a deleted book", async () => {
		insertHighlight("h1", "b2", "spice", null);
		insertBookmark("m1", "b2", "spice");
		insertBookmark("m2", "b1", "spice", true);
		insertEntry("g1", "b2", "spice", null);
		insertBook("b3", "Spice", { deleted: true });
		expect(await searchLibrary("spice")).toEqual([]);
	});

	it("takes % _ \\ and quotes literally", async () => {
		insertHighlight("pct", "b1", "100% sure", null);
		insertHighlight("plain", "b1", "100 sure", null);
		insertHighlight("under", "b1", "snake_case", null);
		insertHighlight("snake", "b1", "snakeXcase", null);
		insertHighlight("slash", "b1", "a\\b", null);
		insertHighlight("ab", "b1", "ab", null);
		insertHighlight("quote", "b1", `she said "it's"`, null);
		expect(await ids("0%")).toEqual({ highlight: ["pct"] });
		expect(await ids("e_c")).toEqual({ highlight: ["under"] });
		expect(await ids("a\\b")).toEqual({ highlight: ["slash"] });
		expect(await ids(`"it's"`)).toEqual({ highlight: ["quote"] });
		expect(await ids("%")).toEqual({ highlight: ["pct"] });
		expect(await ids("'; DROP TABLE books; --")).toEqual({});
		expect(await ids("\u0000")).toEqual({});
		expect(await ids("b\u0000zzz")).toEqual({});
	});

	it("finds a book by its title and author typed together, in either order (LESE-432.6 ac-3)", async () => {
		insertBook("b3", "Dune Notes", { author: "Someone Else" });
		insertBook("b4", "Herbert's dune saga, a guide");
		expect(await ids("dune saga frank herbert")).toEqual({ book: ["b1"] });
		expect(new Set((await ids("herbert dune")).book)).toEqual(new Set(["b1", "b4"]));
		expect(await ids("dune someone frank")).toEqual({});

		const [group] = await searchLibrary("dune frank");
		expect(group?.items[0]?.title.matches).toEqual([[4, 8]]);
		expect(group?.items[0]?.sub?.matches).toEqual([[0, 5]]);
	});

	it("lists the books with the query as typed first", async () => {
		insertBook("b3", "Saga of a dune");
		raw.exec("UPDATE books SET last_read = 9 WHERE id = 'b3'");
		expect(await ids("dune saga")).toEqual({ book: ["b1", "b3"] });
	});

	it("cuts a very long query and finds nothing for a blank one", async () => {
		insertHighlight("h1", "b1", "x".repeat(300), null);
		expect(await ids("x".repeat(5000))).toEqual({ highlight: ["h1"] });
		expect(await searchLibrary("   ")).toEqual([]);
	});

	it("reads at most the cap per kind", async () => {
		const insert = raw.prepare(
			"INSERT INTO bookmarks (id, book_id, word, label, deleted, created_at, updated_at) VALUES (?, 'b1', 7, 'spice', 0, 1, 1)",
		);
		for (let i = 0; i <= KIND_LIMIT; i++) insert.run(`m${i}`);
		expect((await searchLibrary("spice"))[0]?.count).toBe(KIND_LIMIT);
	});
});
