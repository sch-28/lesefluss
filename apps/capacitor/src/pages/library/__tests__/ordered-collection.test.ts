import { describe, expect, it } from "vitest";
import type { CollectionEntry } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import {
	collectionSlots,
	dropIndex,
	joinedOrder,
	lastReadRow,
	missingLabel,
	missingRuns,
	missingSlotName,
	missingSlots,
	movableSlots,
	moveItem,
	nextInOrder,
	nextInSeries,
	numberedSlots,
	type OrderedRow,
	orderedRows,
	orderedSummary,
	readLabel,
	renumber,
	renumberSlots,
	seriesAuthor,
	summaryLabel,
} from "../ordered-collection";

const row = (
	id: string,
	seriesIndex: number | null,
	position: number | null = null,
): OrderedRow => ({
	book: makeBook({ id, title: id }),
	seriesIndex,
	position,
	shownIndex: seriesIndex,
});

describe("ordered collection", () => {
	it("keeps the members' order and skips books that are not loaded", () => {
		const books = new Map([
			["a", makeBook({ id: "a" })],
			["c", makeBook({ id: "c" })],
		]);
		const members = ["c", "b", "a"].map((bookId) => ({
			collectionId: "s",
			bookId,
			seriesIndex: null,
			position: null,
			deleted: false,
			updatedAt: 0,
		}));
		expect(orderedRows(members, books).map((r) => r.book.id)).toEqual(["c", "a"]);
	});

	it("moves an item to its final index", () => {
		expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
		expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
		expect(moveItem(["a", "b"], 1, 9)).toEqual(["a", "b"]);
	});

	it("turns a drop before or after a row into the moved row's final index", () => {
		// a b c d: drag a onto the bottom half of c lands it after c.
		expect(dropIndex(0, 2, true)).toBe(2);
		expect(dropIndex(0, 2, false)).toBe(1);
		expect(dropIndex(3, 0, false)).toBe(0);
		expect(dropIndex(3, 1, true)).toBe(2);
		expect(dropIndex(1, 1, true)).toBe(1);
	});

	it("numbers 1..N in the shown order, writing only the rows whose #N changes", () => {
		const rows = [row("a", 1, 5), row("c", 2.5), row("b", 2), row("d", null)];
		expect(renumber(rows)).toEqual([
			{ bookId: "c", seriesIndex: 2, position: null },
			{ bookId: "b", seriesIndex: 3, position: null },
			{ bookId: "d", seriesIndex: 4, position: null },
		]);
		expect(renumber([row("a", 1), row("b", 2)])).toEqual([]);
	});

	it("summarises the books, finished and reading", () => {
		const rows: OrderedRow[] = [
			{ ...row("a", 1), book: makeBook({ id: "a", wordPosition: 1000 as never, finishedAt: 5 }) },
			{
				...row("b", 2),
				book: makeBook({ id: "b", wordPosition: 400 as never, firstSittingAt: 1 }),
			},
			row("c", 3),
		];
		expect(summaryLabel(orderedSummary(rows))).toBe("3 books · 1 finished · 1 reading");
		expect(summaryLabel(orderedSummary([row("x", 1)]))).toBe("1 book");
	});

	it("orders a series by each book's own number until the members are numbered", () => {
		const books = new Map([
			["c", makeBook({ id: "c", title: "A Hero of Ages", seriesIndex: 3 })],
			["a", makeBook({ id: "a", title: "Mistborn", seriesIndex: 1 })],
			["x", makeBook({ id: "x", title: "Unnumbered" })],
			["b", makeBook({ id: "b", title: "Well of Ascension", seriesIndex: 2 })],
		]);
		const members = ["c", "x", "a", "b"].map((bookId) => ({
			collectionId: "s",
			bookId,
			seriesIndex: null,
			position: null,
			deleted: false,
			updatedAt: 0,
		}));
		const rows = orderedRows(members, books, true);
		expect(rows.map((r) => [r.book.id, r.shownIndex])).toEqual([
			["a", 1],
			["b", 2],
			["c", 3],
			["x", null],
		]);
		expect(orderedRows(members, books).map((r) => r.book.id)).toEqual(["c", "x", "a", "b"]);
		expect(renumber(rows).map((w) => w.bookId)).toEqual(["a", "b", "c", "x"]);
	});

	it("says all finished once every book is", () => {
		const done = (id: string, i: number) => ({
			...row(id, i),
			book: makeBook({ id, finishedAt: 1 }),
		});
		expect(summaryLabel(orderedSummary([done("a", 1), done("b", 2)]))).toBe(
			"2 books · all finished",
		);
	});

	it("offers to continue the book under way, else to start the next, else to open #1", () => {
		const reading = {
			...row("b", 2),
			book: makeBook({ id: "b", wordPosition: 400 as never, firstSittingAt: 1 }),
		};
		const done = { ...row("a", 1), book: makeBook({ id: "a", finishedAt: 1 }) };
		expect(nextInSeries([done, reading, row("c", 3)])?.label).toBe("Continue #2");
		expect(nextInSeries([done, row("c", 3)])?.label).toBe("Start #3");
		expect(nextInSeries([done])?.label).toBe("Open #1");
		expect(nextInSeries([])).toBeNull();
	});

	it("invents no #1 for a collection without series numbers (LESE-372)", () => {
		const unnumbered = { ...row("a", 1), shownIndex: null };
		expect(nextInSeries([unnumbered])?.label).toBe("Start");
	});

	it("names the author once when the books share one", () => {
		const by = (id: string, author: string | null) => ({
			...row(id, 1),
			book: makeBook({ id, author }),
		});
		expect(seriesAuthor([by("a", "Brandon Sanderson"), by("b", null)])).toBe("Brandon Sanderson");
		expect(seriesAuthor([by("a", "Ann"), by("b", "Bob")])).toBeNull();
	});
});

describe("missingRuns and missingLabel", () => {
	const at = (shownIndex: number | null) => ({ shownIndex });
	const label = (...indexes: (number | null)[]) => {
		const rows = indexes.map(at);
		return missingLabel(missingRuns(rows), rows.length);
	};

	it("names the gaps below the highest #N, so a series with #1, #2 and #4 says #3 is missing", () => {
		expect(missingRuns([at(1), at(2), at(4)])).toEqual([[3, 3]]);
		expect(label(1, 2, 4)).toBe("missing #3");
		expect(missingRuns([at(1), at(1.5), at(2), at(null)])).toEqual([]);
		expect(label(1, 1.5, 2, null)).toBeNull();
	});

	it("folds a run of gaps into a range and counts them once there are many runs", () => {
		expect(label(1, 5, 6, 7, 8)).toBe("missing #2–#4");
		expect(label(2, 4, 5)).toBe("missing #1, #3");
		expect(label(1, 3, 5, 7, 9, 10)).toBe("missing 4 books");
	});

	it("says nothing when the gaps outnumber the books, as with year-numbered anthologies", () => {
		expect(label(2019, 2020)).toBeNull();
		expect(label(1, 5, 41)).toBeNull();
	});
});

describe("missingSlots", () => {
	const entry = (
		id: string,
		seriesIndex: number | null,
		position: number | null = null,
	): CollectionEntry => ({
		id,
		collectionId: "c1",
		title: id,
		author: null,
		bookSeriesName: null,
		bookSeriesNumber: null,
		bookSeriesVolume: null,
		seriesIndex,
		position,
		sourceSha256: null,
		linkedBookId: null,
		deleted: false,
		createdAt: 1,
		updatedAt: 1,
	});
	const shape = (slots: ReturnType<typeof missingSlots>) =>
		slots.map((s) => (s.kind === "entry" ? `${s.entry.id}@${s.index}` : `#${s.index}`));

	it("shows entries and series gaps as one list, an entry filling its gap", () => {
		const rows = [row("a", 1), row("b", 5)];
		expect(shape(missingSlots(rows, [entry("x", 3), entry("y", null)], true))).toEqual([
			"#2",
			"x@3",
			"#4",
			"y@null",
		]);
	});

	it("names no gaps outside a series, or when the numbers are not one run", () => {
		expect(shape(missingSlots([row("a", 1), row("b", 3)], [entry("x", 9)]))).toEqual(["x@9"]);
		expect(shape(missingSlots([row("a", 1), row("b", 40)], [], true))).toEqual([]);
	});

	it("counts only numbered places against the gaps", () => {
		const unnumbered = ["p", "q", "r", "s", "t"].map((id) => entry(id, null));
		expect(shape(missingSlots([row("a", 1), row("b", 6)], unnumbered, true))).toEqual([
			"p@null",
			"q@null",
			"r@null",
			"s@null",
			"t@null",
		]);
	});
});

describe("collection page slots", () => {
	const entry = (
		id: string,
		seriesIndex: number | null,
		position: number | null = null,
	): CollectionEntry => ({
		id,
		collectionId: "c1",
		title: id,
		author: null,
		bookSeriesName: null,
		bookSeriesNumber: null,
		bookSeriesVolume: null,
		seriesIndex,
		position,
		sourceSha256: null,
		linkedBookId: null,
		deleted: false,
		createdAt: 1,
		updatedAt: 1,
	});
	const shape = (slots: ReturnType<typeof collectionSlots>) =>
		slots.map((s) =>
			s.kind === "book"
				? `${s.row.book.id}@${s.index}`
				: s.kind === "entry"
					? `${s.entry.id}@${s.index}`
					: `#${s.index}`,
		);

	it("merges books, entries without a book and series gaps into one #N order", () => {
		const slots = collectionSlots(
			[row("a", 1), row("c", 4), row("z", null)],
			[entry("x", 2), entry("y", null)],
			true,
		);
		expect(shape(slots)).toEqual(["a@1", "x@2", "#3", "c@4", "z@null", "y@null"]);
	});

	it("puts a book before an entry at the same #N", () => {
		expect(shape(collectionSlots([row("a", 2)], [entry("x", 2)]))).toEqual(["a@2", "x@2"]);
	});

	it("keeps a shared copy's order where numbers tie or are missing: no book jumps ahead of an entry it followed", () => {
		const slots = collectionSlots(
			[row("b1", 1, 1), row("b2", null, 2), row("b3", null, 4)],
			[entry("e0", 1, 0), entry("e3", null, 3)],
		);
		expect(shape(slots)).toEqual(["e0@1", "b1@1", "b2@null", "e3@null", "b3@null"]);
	});

	it("renumbers books and entries together, writing only the changed numbers", () => {
		const slots = movableSlots(collectionSlots([row("a", 1), row("c", 4)], [entry("x", 2)], true));
		expect(shape(slots)).toEqual(["a@1", "x@2", "c@4"]);
		const reversed = [...slots].reverse();
		expect(renumberSlots(reversed)).toEqual({
			books: [
				{ bookId: "c", seriesIndex: 1, position: null },
				{ bookId: "a", seriesIndex: 3, position: null },
			],
			entries: [],
		});
		expect(shape(numberedSlots(reversed))).toEqual(["c@1", "x@2", "a@3"]);
	});

	it("closes a gap up when the order is saved", () => {
		const slots = movableSlots(collectionSlots([row("a", 1), row("c", 3)], [], true));
		expect(renumberSlots(slots).books).toEqual([{ bookId: "c", seriesIndex: 2, position: null }]);
	});

	it("an unordered collection lists in join order, a manual position first", () => {
		const books = new Map(["a", "b", "c"].map((id) => [id, makeBook({ id })]));
		const member = (bookId: string, position: number | null, updatedAt: number) => ({
			collectionId: "u",
			bookId,
			seriesIndex: null,
			position,
			deleted: false,
			updatedAt,
		});
		const rows = joinedOrder(
			[member("a", null, 5), member("b", null, 1), member("c", 0, 9)],
			books,
		);
		expect(rows.map((r) => r.book.id)).toEqual(["c", "b", "a"]);
	});

	it("continues an unordered collection with the member read last, none when nothing was read", () => {
		const read = (id: string, lastRead: number | null): OrderedRow => ({
			...row(id, null),
			book: makeBook({ id, lastRead }),
		});
		expect(lastReadRow([read("a", 5), read("b", 9), read("c", null)])?.book.id).toBe("b");
		expect(lastReadRow([read("a", null)])).toBeNull();
	});

	it("counts entries without a book in the read total", () => {
		const done = { ...row("a", 1), book: makeBook({ id: "a", status: "finished" }) };
		expect(readLabel([done, row("b", 2)], 3)).toBe("1 / 5 read");
	});
});

describe("next in order", () => {
	const entry = (
		id: string,
		seriesIndex: number | null,
		position: number | null = null,
	): CollectionEntry => ({
		id,
		collectionId: "c1",
		title: `Entry ${id}`,
		author: null,
		bookSeriesName: null,
		bookSeriesNumber: null,
		bookSeriesVolume: null,
		seriesIndex,
		position,
		sourceSha256: null,
		linkedBookId: null,
		deleted: false,
		createdAt: 1,
		updatedAt: 1,
	});
	const nextId = (result: ReturnType<typeof nextInOrder>) =>
		result?.kind === "book" ? result.slot.row.book.id : result?.kind;

	it("offers the book after this one", () => {
		const slots = collectionSlots([row("a", 1), row("b", 2), row("c", 3)], []);
		expect(nextId(nextInOrder(slots, "a"))).toBe("b");
		expect(nextInOrder(slots, "b")).toMatchObject({ kind: "book", skipped: [] });
	});

	it("skips entries without a book and series gaps, naming them", () => {
		const slots = collectionSlots([row("a", 1), row("d", 4)], [entry("e", 2)], true);
		const next = nextInOrder(slots, "a");
		expect(nextId(next)).toBe("d");
		expect(next?.skipped.map(missingSlotName)).toEqual(["#2 Entry e", "#3"]);
	});

	it("ends after the last book, with the missing ones after it", () => {
		const slots = collectionSlots([row("a", 1)], [entry("e", 2), entry("u", null)]);
		const end = nextInOrder(slots, "a");
		expect(end?.kind).toBe("end");
		expect(end?.skipped.map(missingSlotName)).toEqual(["#2 Entry e", "Entry u"]);
	});

	it("has nothing for a book outside the order", () => {
		expect(nextInOrder(collectionSlots([row("a", 1)], []), "z")).toBeNull();
	});
});
