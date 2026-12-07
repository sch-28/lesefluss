import type { SyncBook } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	claimsMetadata,
	claimsSeries,
	groupBooksByMergeRules,
	keptNewerPosition,
	withFirstSittings,
	withPositionsInText,
} from "./sync-book-upsert";

function makeBook(overrides: Partial<SyncBook> = {}): SyncBook {
	return {
		bookId: "deadbeef",
		title: "T",
		author: null,
		fileSize: 0,
		wordCount: 0,
		wordPosition: 0,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1000,
		...overrides,
	};
}

// Which merge rules a push gets hangs entirely on this answer, and the
// integration tests that cover the consequence need a database.
describe("claimsMetadata", () => {
	it("is false for a payload from a client that pre-dates the columns", () => {
		expect(claimsMetadata(makeBook())).toBe(false);
	});

	it("is true when the reader cleared a value, which is not the same as never having one", () => {
		expect(claimsMetadata(makeBook({ rating: null }))).toBe(true);
		expect(claimsMetadata(makeBook({ description: null }))).toBe(true);
	});

	it("is true for a set value", () => {
		expect(claimsMetadata(makeBook({ status: "dropped" }))).toBe(true);
	});

	it("is true when only one of the six is present", () => {
		for (const field of [
			"description",
			"language",
			"status",
			"rating",
			"review",
			"tags",
		] as const) {
			expect(claimsMetadata(makeBook({ [field]: null }))).toBe(true);
		}
	});
});

describe("claimsSeries", () => {
	it("is false for a payload without the series fields, even one claiming metadata", () => {
		expect(claimsSeries(makeBook())).toBe(false);
		expect(claimsSeries(makeBook({ status: "reading", hideFromProfile: true }))).toBe(false);
	});

	it("is true when any series field is present, a cleared one included", () => {
		expect(claimsSeries(makeBook({ seriesName: null }))).toBe(true);
		expect(claimsSeries(makeBook({ seriesIndex: 2.5 }))).toBe(true);
		expect(claimsSeries(makeBook({ seriesUpdatedAt: 0 }))).toBe(true);
	});

	it("is not part of the metadata claim", () => {
		expect(claimsMetadata(makeBook({ seriesName: "Dune", seriesUpdatedAt: 1 }))).toBe(false);
	});

	it("splits a push so a book without series fields never shares the claiming merge", () => {
		const groups = groupBooksByMergeRules([
			makeBook({ bookId: "a", seriesName: "Dune", seriesUpdatedAt: 1 }),
			makeBook({ bookId: "b" }),
			makeBook({ bookId: "c", seriesName: null, seriesUpdatedAt: 1 }),
		]);
		expect(groups.map((g) => g.map((b) => b.bookId))).toEqual([["a", "c"], ["b"]]);
	});
});

describe("withFirstSittings", () => {
	const session = (bookId: string, startedAt: number, durationMs: number) => ({
		bookId,
		startedAt,
		durationMs,
	});

	it("marks a book from the earliest sitting of a minute or more in the push", () => {
		const [book] = withFirstSittings(
			[makeBook()],
			[session("deadbeef", 300, 60_000), session("deadbeef", 200, 90_000)],
		);
		expect(book.firstSittingAt).toBe(200);
	});

	it("ignores a short sitting, and keeps an earlier marker the book carries", () => {
		expect(
			withFirstSittings([makeBook()], [session("deadbeef", 100, 59_999)])[0].firstSittingAt,
		).toBeUndefined();
		expect(
			withFirstSittings([makeBook({ firstSittingAt: 50 })], [session("deadbeef", 100, 60_000)])[0]
				.firstSittingAt,
		).toBe(50);
	});

	it("leaves books without a sitting in the push alone", () => {
		const [book] = withFirstSittings([makeBook()], [session("other000", 100, 60_000)]);
		expect(book.firstSittingAt).toBeUndefined();
	});
});

describe("withPositionsInText", () => {
	const stored = (
		wordCount: number | null,
		contentRev: number,
		unit: { positionUnit: string; hasText: boolean; isChapter?: boolean } = {
			positionUnit: "word",
			hasText: true,
		},
	) =>
		new Map([
			[
				"deadbeef",
				{
					isChapter: false,
					...unit,
					wordPosition: 10,
					wordCount,
					contentRev,
					updatedAt: new Date(500),
					deleted: false,
				},
			],
		]);
	const pushed = (wordPosition: number, overrides: Partial<SyncBook> = {}) =>
		makeBook({ wordPosition, wordCount: 1000, contentRev: 1, ...overrides });

	it("measures a position translated from an older text against the stored, newer text", () => {
		const { rejected } = withPositionsInText([pushed(1500)], stored(2000, 2));
		expect(rejected).toEqual([]);
	});

	it("rejects a position past the stored text when the push comes from an older one", () => {
		const { rejected } = withPositionsInText([pushed(2500)], stored(2000, 2));
		expect(rejected).toEqual(["deadbeef"]);
	});

	it("measures against the pushed text when it is the stored one or newer", () => {
		expect(withPositionsInText([pushed(1500)], stored(2000, 1)).rejected).toEqual(["deadbeef"]);
		const newer = pushed(1500, { contentRev: 2, wordCount: 1600 });
		expect(withPositionsInText([newer], stored(1000, 1)).rejected).toEqual([]);
	});

	it("keeps a tombstone's position within the column without rejecting it", () => {
		const tombstone = pushed(2 ** 40, { deleted: true });
		const { books, rejected } = withPositionsInText([tombstone], stored(1000, 1));
		expect(rejected).toEqual([]);
		expect(books[0].wordPosition).toBe(10);
		expect(withPositionsInText([tombstone], new Map()).books[0].wordPosition).toBe(0);
	});

	it("falls back to the stored count when the push carries none", () => {
		const { rejected } = withPositionsInText([pushed(1500, { wordCount: null })], stored(1000, 1));
		expect(rejected).toEqual(["deadbeef"]);
	});

	it("keeps the stored word and revision of a rejected book", () => {
		const { books } = withPositionsInText([pushed(2500, { updatedAt: 900 })], stored(2000, 2));
		expect(books[0]).toMatchObject({ wordPosition: 10, updatedAt: 500, metadataUpdatedAt: 900 });
	});
});

describe("keptNewerPosition", () => {
	const at = (ms: number) => new Date(ms);
	const pushed = { wordPosition: 100, updatedAt: at(2000) };

	it("tells the client its word lost to a strictly newer stored one", () => {
		expect(
			keptNewerPosition(pushed, { wordPosition: 400, updatedAt: at(2001), deleted: false }),
		).toBe(true);
	});

	it("is not stale when the pushed word landed, or tied and won", () => {
		expect(
			keptNewerPosition(pushed, { wordPosition: 100, updatedAt: at(5000), deleted: false }),
		).toBe(false);
		expect(
			keptNewerPosition(pushed, { wordPosition: 400, updatedAt: at(2000), deleted: false }),
		).toBe(false);
	});

	it("does not report a deleted book's position", () => {
		expect(
			keptNewerPosition(pushed, { wordPosition: 400, updatedAt: at(9000), deleted: true }),
		).toBe(false);
	});
});

describe("withPositionsInText across units", () => {
	const page = { positionUnit: "page", hasText: false };
	const stored = (unit: { positionUnit: string; hasText: boolean; isChapter?: boolean }) =>
		new Map([
			[
				"deadbeef",
				{
					isChapter: false,
					...unit,
					wordPosition: 4500,
					wordCount: 10_000,
					contentRev: 1,
					updatedAt: new Date(500),
					deleted: false,
				},
			],
		]);

	it("leaves a word position for a page book to the merge, which drops it", () => {
		const { books, rejected } = withPositionsInText(
			[makeBook({ wordPosition: 90_000, wordCount: 120_000 })],
			stored(page),
		);
		expect(rejected).toEqual([]);
		expect(books[0].wordPosition).toBe(90_000);
	});

	it("still measures a page position against the page count", () => {
		const { rejected } = withPositionsInText(
			[makeBook({ positionUnit: "page", wordPosition: 11_000, wordCount: 10_000 })],
			stored(page),
		);
		expect(rejected).toEqual(["deadbeef"]);
	});

	it("leaves a page position for a textless chapter row to the merge, which drops it", () => {
		const { books, rejected } = withPositionsInText(
			[makeBook({ positionUnit: "page", wordPosition: 11_000, wordCount: 10_000 })],
			stored({ positionUnit: "word", hasText: false, isChapter: true }),
		);
		expect(rejected).toEqual([]);
		expect(books[0].wordPosition).toBe(11_000);
	});
});
