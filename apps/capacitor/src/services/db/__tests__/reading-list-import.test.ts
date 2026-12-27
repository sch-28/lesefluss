import type { SQLInputValue } from "node:sqlite";
import { pickParser, type RawInput } from "@lesefluss/book-import";
import { buildCbz, comicInfoXml, pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { seriesCollectionId } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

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
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
afterAll(close);

const { createReadingListCollection, importReadingList } = await import(
	"../../reading-list-import"
);
const { parseReadingOrderText } = await import(
	"@lesefluss/book-import/reading-list/reading-order-text"
);
const { applyBookSeriesPlan, reconcileCollections } = await import("../../series-collections");
const { queries } = await import("../queries");

function insertBook(id: string, overrides: Record<string, SQLInputValue> = {}) {
	const row: Record<string, SQLInputValue> = {
		id,
		title: id,
		file_format: "cbz",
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

const rowCounts = () => ({
	collections: (raw.prepare("SELECT count(*) AS n FROM collections").get() as { n: number }).n,
	entries: (raw.prepare("SELECT count(*) AS n FROM collection_entries").get() as { n: number }).n,
});

const cbl = (books: string) =>
	new TextEncoder().encode(
		`<?xml version="1.0"?><ReadingList><Name>Marvel part 7</Name><Books>${books}</Books></ReadingList>`,
	);

const codeOf = async (work: Promise<unknown>) => {
	try {
		await work;
		return "resolved";
	} catch (err) {
		return (err as Error).message;
	}
};

beforeEach(() => {
	raw.exec(
		"DELETE FROM collections; DELETE FROM collection_books; DELETE FROM collection_entries; DELETE FROM books;",
	);
});

describe("importReadingList", () => {
	it("keeps every issue in the list's order, the library's issues in their place and the rest missing", async () => {
		insertBook("xmen141", { series_name: "Uncanny X-Men", series_index: 141 });
		insertBook("avengers1", { series_name: "the avengers", series_index: 1 });
		insertBook("unrelated", { series_name: "Saga", series_index: 1 });
		const result = await importReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="141" Volume="1963"/>' +
					'<Book Series="X-Factor" Number="1"/>' +
					'<Book Series="The Avengers" Number="1"/>' +
					'<Book Series="X-Factor" Number="1.MU"/>',
			),
			"list.cbl",
		);
		expect(result).toMatchObject({ name: "Marvel part 7", total: 4, inLibrary: 2 });
		const [collection] = await queries.getCollections();
		expect(collection).toMatchObject({
			id: result.collectionId,
			ordered: true,
			display: null,
			seriesKey: null,
		});
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([
			["xmen141", 1],
			["avengers1", 3],
		]);
		const missing = await queries.getCollectionEntries(result.collectionId);
		expect(missing.map((e) => [e.title, e.seriesIndex])).toEqual([
			["X-Factor #1", 2],
			["X-Factor #1.MU", 4],
		]);
	});

	it("links an issue imported later into its place", async () => {
		const result = await importReadingList(
			cbl('<Book Series="Saga" Number="1"/><Book Series="Saga" Number="2"/>'),
			"saga.cbl",
		);
		expect(result.inLibrary).toBe(0);
		insertBook("saga2", { series_name: "Saga", series_index: 2 });
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["saga2", 2]]);
		expect((await queries.getCollectionEntries(result.collectionId)).map((e) => e.title)).toEqual([
			"Saga #1",
		]);
	});

	it("links a book whose series and number were set by hand, with no series in its file", async () => {
		insertBook("saga2");
		const result = await importReadingList(
			cbl('<Book Series="Saga" Number="1"/><Book Series="Saga" Number="2"/>'),
			"saga.cbl",
		);
		expect(result.inLibrary).toBe(0);
		await applyBookSeriesPlan("saga2", {
			remove: null,
			add: { kind: "new", name: "Saga", index: 2 },
		});
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["saga2", 2]]);
	});

	it("links by the number set by hand over the file's, and by the series the book was moved to", async () => {
		insertBook("renumbered", { series_name: "Saga", series_index: 9 });
		insertBook("other", { series_name: "Saga", series_index: 1, added_at: 1 });
		await reconcileCollections();
		await applyBookSeriesPlan("renumbered", {
			remove: null,
			add: { kind: "collection", collectionId: seriesCollectionId("saga"), index: 3 },
		});
		await applyBookSeriesPlan("other", {
			remove: seriesCollectionId("saga"),
			add: { kind: "new", name: "Paper Girls", index: 1 },
		});
		const result = await importReadingList(
			cbl(
				'<Book Series="Saga" Number="9"/><Book Series="Saga" Number="3"/>' +
					'<Book Series="Saga" Number="1"/><Book Series="Paper Girls" Number="1"/>',
			),
			"mixed.cbl",
		);
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([
			["renumbered", 2],
			["other", 4],
		]);
	});

	it("keeps the place of an issue listed twice when the library has it", async () => {
		insertBook("xmen1", { series_name: "Uncanny X-Men", series_index: 1 });
		const result = await importReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="1" Volume="1963"/>' +
					'<Book Series="Saga" Number="1"/>' +
					'<Book Series="Uncanny X-Men" Number="1" Volume="2013"/>',
			),
			"list.cbl",
		);
		expect(result).toMatchObject({ total: 3, inLibrary: 1 });
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["xmen1", 1]]);
		const missing = await queries.getCollectionEntries(result.collectionId);
		expect(missing.map((e) => [e.title, e.seriesIndex])).toEqual([
			["Saga #1", 2],
			["Uncanny X-Men (2013) #1", 3],
		]);
	});

	it("links by volume when both name one, by series and number otherwise", async () => {
		insertBook("xmen1963", {
			series_name: "Uncanny X-Men",
			series_index: 1,
			series_volume: "1963",
		});
		insertBook("xmen2013", {
			series_name: "Uncanny X-Men",
			series_index: 1,
			series_volume: "2013",
			added_at: 1,
		});
		insertBook("saga1", { series_name: "Saga", series_index: 1 });
		insertBook("hulk1", { series_name: "Hulk", series_index: 1, series_volume: "1962" });
		const result = await importReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="1" Volume="2013"/>' +
					'<Book Series="Uncanny X-Men" Number="1" Volume="1963"/>' +
					'<Book Series="Saga" Number="1" Volume="2012"/>' +
					'<Book Series="Hulk" Number="1" Volume="2008"/>' +
					'<Book Series="Hulk" Volume="1962"/>',
			),
			"list.cbl",
		);
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([
			["xmen2013", 1],
			["xmen1963", 2],
			["saga1", 3],
		]);
		const missing = await queries.getCollectionEntries(result.collectionId);
		expect(missing.map((e) => [e.title, e.seriesIndex])).toEqual([
			["Hulk (2008) #1", 4],
			["Hulk (1962)", 5],
		]);
	});

	it("keeps a volume's entry missing across passes when an entry naming no volume came first", async () => {
		insertBook("xmen2013", {
			series_name: "Uncanny X-Men",
			series_index: 1,
			series_volume: "2013",
		});
		const result = await importReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="1"/>' +
					'<Book Series="Uncanny X-Men" Number="1" Volume="2013"/>',
			),
			"list.cbl",
		);
		await reconcileCollections();
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["xmen2013", 1]]);
		const missing = await queries.getCollectionEntries(result.collectionId);
		expect(missing.map((e) => [e.title, e.seriesIndex])).toEqual([["Uncanny X-Men (2013) #1", 2]]);
	});

	it("keeps a volume's entry missing across passes when its issue went to a bookless volume", async () => {
		insertBook("xmen1", { series_name: "Uncanny X-Men", series_index: 1 });
		const result = await importReadingList(
			cbl(
				'<Book Series="Uncanny X-Men" Number="1" Volume="1963"/>' +
					'<Book Series="Uncanny X-Men" Number="1" Volume="2013"/>',
			),
			"list.cbl",
		);
		await reconcileCollections();
		await reconcileCollections();
		const missing = await queries.getCollectionEntries(result.collectionId);
		expect(missing.map((e) => e.title)).toEqual(["Uncanny X-Men (2013) #1"]);
	});

	it("creates nothing for a broken, hostile, empty or oversized list", async () => {
		const files: Array<[Uint8Array, string]> = [
			[new TextEncoder().encode("<ReadingList><Books><Book"), "READING_LIST_BROKEN"],
			[
				new TextEncoder().encode(
					'<!DOCTYPE r [<!ENTITY a "aaaa">]><ReadingList><Books><Book Series="&a;"/></Books></ReadingList>',
				),
				"READING_LIST_BROKEN",
			],
			[cbl(""), "READING_LIST_EMPTY"],
			[cbl('<Book Series="A" Number="1"/>'.repeat(2001)), "READING_LIST_TOO_LARGE"],
		];
		for (const [bytes, code] of files) {
			expect(await codeOf(importReadingList(bytes, "bad.cbl"))).toBe(code);
		}
		expect(rowCounts()).toEqual({ collections: 0, entries: 0 });
	});

	it("creates nothing when the entries would pass what one sync push carries", async () => {
		await queries.createOrderedCollectionWithEntries(
			"Earlier",
			Array.from({ length: 4000 }, (_, i) => ({ title: `Issue ${i}` })),
		);
		const before = rowCounts();
		expect(
			await codeOf(importReadingList(cbl('<Book Series="A" Number="1"/>'.repeat(1001)), "big.cbl")),
		).toBe("COLLECTION_ENTRIES_FULL");
		expect(rowCounts()).toEqual(before);
	});

	it("leaves no collection behind when writing its entries fails", async () => {
		expect(
			await codeOf(
				queries.createOrderedCollectionWithEntries("Half", [{ title: "One" }, { title: "  " }]),
			),
		).toBe("Entry title is empty");
		expect(rowCounts()).toEqual({ collections: 0, entries: 0 });
	});
});

describe("a comic's ComicInfo series and number", () => {
	const page = { name: "1.png", data: pngHeader(800, 1200) };
	const comic = async (body: string) => {
		const bytes = await buildCbz({
			entries: [page, { name: "ComicInfo.xml", data: comicInfoXml(body) }],
		});
		const input: RawInput = { kind: "bytes", bytes, fileName: "c.cbz" };
		return (await pickParser(input)).parse(input);
	};

	it("puts the book in its series and sorts it by number", async () => {
		const later = await comic("<Series>Saga</Series><Number>12</Number>");
		const first = await comic("<Series>Saga</Series><Number>2</Number>");
		insertBook("later", {
			series_name: later.seriesName ?? null,
			series_index: later.seriesIndex ?? null,
			added_at: 1,
		});
		insertBook("first", {
			series_name: first.seriesName ?? null,
			series_index: first.seriesIndex ?? null,
			added_at: 2,
		});
		await reconcileCollections();
		const members = await queries.getCollectionMembers(seriesCollectionId("saga"));
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([
			["first", 2],
			["later", 12],
		]);
	});
});

describe("createReadingListCollection from pasted lines", () => {
	it("links the single-issue books an equivalent .cbl links", async () => {
		insertBook("av35", { series_name: "Avengers", series_index: 35, series_volume: "5" });
		insertBook("na1", { series_name: "New Avengers", series_index: 1 });
		const pasted = await createReadingListCollection(
			parseReadingOrderText(
				"Avengers Vol. 5 #35\nNew Avengers Vol. 3 #1-2\nInfinity (Event)",
				"Pasted",
			),
		);
		const fromCbl = await importReadingList(
			cbl(
				'<Book Series="Avengers" Volume="5" Number="35"/><Book Series="New Avengers" Volume="3" Number="1"/><Book Series="New Avengers" Volume="3" Number="2"/><Book Series="Infinity"/>',
			),
			"x.cbl",
		);
		// The event holds its place but is no issue, so the toast never says "2 of 4 issues" (LESE-421.2).
		expect({ total: pasted.total, inLibrary: pasted.inLibrary }).toEqual({
			total: 3,
			inLibrary: 2,
		});
		expect({ total: fromCbl.total, inLibrary: fromCbl.inLibrary }).toEqual({
			total: 3,
			inLibrary: 2,
		});
		const linked = (collectionId: string) =>
			raw
				.prepare(
					"SELECT linked_book_id AS book FROM collection_entries WHERE collection_id = ? ORDER BY position",
				)
				.all(collectionId)
				.map((row) => (row as { book: string | null }).book);
		expect(linked(pasted.collectionId)).toEqual(["av35", "na1", null, null]);
		expect(linked(fromCbl.collectionId)).toEqual(linked(pasted.collectionId));
	});

	it("links a Vol. N line to a book tagged with the volume's start year", async () => {
		insertBook("av1", { series_name: "Avengers", series_index: 1, series_volume: "2012" });
		const result = await createReadingListCollection(
			parseReadingOrderText("Avengers Vol. 5 #1\nAvengers Vol. 3 #1", "Pasted"),
		);
		expect(result.inLibrary).toBe(1);
	});

	it("leaves a Vol. N line missing when several start-year volumes could be it", async () => {
		insertBook("av2012", { series_name: "Avengers", series_index: 1, series_volume: "2012" });
		insertBook("av2018", { series_name: "Avengers", series_index: 1, series_volume: "2018" });
		const result = await createReadingListCollection(
			parseReadingOrderText("Avengers Vol. 5 #1", "Pasted"),
		);
		await reconcileCollections();
		expect(result.inLibrary).toBe(0);
		expect(await queries.getCollectionMembers(result.collectionId)).toEqual([]);
	});

	it.each([
		["older first", 0, 1],
		["newer first", 1, 0],
	])("links a Vol. N line to the volume its year falls in, %s", async (_, older, newer) => {
		insertBook("av2012", {
			series_name: "Avengers",
			series_index: 1,
			series_volume: "2012",
			added_at: older,
		});
		insertBook("av2018", {
			series_name: "Avengers",
			series_index: 1,
			series_volume: "2018",
			added_at: newer,
		});
		const result = await createReadingListCollection(
			parseReadingOrderText("Avengers Vol. 8 #1 (2018)\nAvengers Vol. 5 #1 (2013)", "Pasted"),
		);
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([
			["av2018", 1],
			["av2012", 2],
		]);
	});

	it("uses a line's year alone to pick the volume, and leaves it missing before every volume", async () => {
		insertBook("av2012", { series_name: "Avengers", series_index: 1, series_volume: "2012" });
		insertBook("av2018", { series_name: "Avengers", series_index: 1, series_volume: "2018" });
		const result = await createReadingListCollection(
			parseReadingOrderText("Avengers #1 (2013)\nAvengers Vol. 4 #1 (2010)", "Pasted"),
		);
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["av2012", 1]]);
	});

	it("keeps a list's year on the entry, so a later pass picks the same volume", async () => {
		const result = await createReadingListCollection(
			parseReadingOrderText("Avengers Vol. 8 #1 (2018)", "Pasted"),
		);
		insertBook("av2012", { series_name: "Avengers", series_index: 1, series_volume: "2012" });
		insertBook("av2018", { series_name: "Avengers", series_index: 1, series_volume: "2018" });
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => m.bookId)).toEqual(["av2018"]);
	});

	it("reads a release year a year ahead of the start year, unless another volume could be meant", async () => {
		insertBook("ff2013", { series_name: "FF", series_index: 1, series_volume: "2013" });
		insertBook("hulk2010", { series_name: "Hulk", series_index: 1, series_volume: "2010" });
		insertBook("hulk2013", { series_name: "Hulk", series_index: 1, series_volume: "2013" });
		const result = await createReadingListCollection(
			parseReadingOrderText("FF Vol. 2 #1 (2012)\nHulk Vol. 3 #1 (2012)", "Pasted"),
		);
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => m.bookId)).toEqual(["ff2013"]);
	});

	it("links a .cbl start-year volume to an ordinal volume only when there is one", async () => {
		insertBook("av5", { series_name: "Avengers", series_index: 1, series_volume: "5" });
		insertBook("av8", { series_name: "Avengers", series_index: 1, series_volume: "8" });
		insertBook("hulk2", { series_name: "Hulk", series_index: 1, series_volume: "2" });
		const result = await importReadingList(
			cbl(
				'<Book Series="Avengers" Number="1" Volume="2012"/>' +
					'<Book Series="Hulk" Number="1" Volume="2008"/>',
			),
			"list.cbl",
		);
		await reconcileCollections();
		const members = await queries.getCollectionMembers(result.collectionId);
		expect(members.map((m) => [m.bookId, m.seriesIndex])).toEqual([["hulk2", 2]]);
	});
});
