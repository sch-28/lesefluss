// @vitest-environment node

import type { SQLInputValue } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
afterAll(close);

const collections = await import("../queries/collections");

function insertBook(id: string, overrides: Record<string, SQLInputValue> = {}) {
	const row: Record<string, SQLInputValue> = {
		id,
		title: id,
		file_format: "epub",
		size: 1,
		word_position: 0,
		word_count: 1000,
		is_active: 0,
		added_at: 0,
		deleted: 0,
		...overrides,
	};
	const keys = Object.keys(row);
	raw
		.prepare(`INSERT INTO books (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
		.run(...Object.values(row));
}

function insertCollection(id: string, name: string, extra = "", values = "") {
	raw.exec(
		`INSERT INTO collections (id, name, sort_order, created_at, updated_at${extra}) VALUES ('${id}', '${name}', 0, 1, 1${values})`,
	);
}

function addMember(collectionId: string, bookId: string, seriesIndex: number | null) {
	raw
		.prepare(
			"INSERT INTO collection_books (collection_id, book_id, series_index, updated_at) VALUES (?, ?, ?, 1)",
		)
		.run(collectionId, bookId, seriesIndex);
}

const read = (id: string) =>
	raw.prepare("SELECT display, description, updated_at FROM collections WHERE id = ?").get(id);

beforeEach(() => {
	raw.exec("DELETE FROM collections; DELETE FROM collection_books; DELETE FROM books;");
});

describe("card display and description", () => {
	it("switches to a card and back, stamping the row so it syncs", async () => {
		insertCollection("c1", "Discworld");
		await collections.setCollectionDisplay("c1", "card", 50);
		expect(read("c1")).toEqual({ display: "card", description: null, updated_at: 50 });
		await collections.editCollection("c1", { display: null }, 60);
		expect(read("c1")).toMatchObject({ display: null, updated_at: 60 });
	});

	it("saves a trimmed description and clears a blank one", async () => {
		insertCollection("c1", "Discworld");
		await collections.editCollection("c1", { description: "  The city books.  " }, 50);
		expect(read("c1")).toMatchObject({ description: "The city books." });
		await collections.editCollection("c1", { description: "   " }, 60);
		expect(read("c1")).toMatchObject({ description: null });
	});

	it("an edit that names neither leaves both alone", async () => {
		insertCollection("c1", "Discworld", ", display, description", ", 'card', 'Kept'");
		await collections.editCollection("c1", { name: "Renamed" }, 50);
		expect(read("c1")).toMatchObject({ display: "card", description: "Kept" });
	});
});

describe("getMembershipDetails", () => {
	it("names each live collection of a book with its #N, a series falling back to the book's own number", async () => {
		insertBook("aaaaaaaa", { series_index: 3 });
		insertBook("bbbbbbbb", { deleted: 1 });
		insertCollection("c1", "Reading order", ", ordered, display", ", 1, 'card'");
		insertCollection("s1", "Dune", ", ordered, series_key", ", 1, 'dune'");
		insertCollection("u1", "Favourites");
		insertCollection("x1", "Gone", ", deleted", ", 1");
		addMember("c1", "aaaaaaaa", 2);
		addMember("s1", "aaaaaaaa", null);
		addMember("u1", "aaaaaaaa", null);
		addMember("x1", "aaaaaaaa", 1);
		addMember("u1", "bbbbbbbb", null);

		const details = await collections.getMembershipDetails();
		expect(details.has("bbbbbbbb")).toBe(false);
		expect(
			[...(details.get("aaaaaaaa") ?? [])].sort((a, b) =>
				a.collectionId.localeCompare(b.collectionId),
			),
		).toEqual([
			{
				collectionId: "c1",
				name: "Reading order",
				ordered: true,
				isSeries: false,
				isCard: true,
				number: 2,
			},
			{ collectionId: "s1", name: "Dune", ordered: true, isSeries: true, isCard: false, number: 3 },
			{
				collectionId: "u1",
				name: "Favourites",
				ordered: false,
				isSeries: false,
				isCard: false,
				number: null,
			},
		]);
	});
});
