import { describe, expect, it } from "vitest";
import {
	BookRevisionMapSchema,
	translateThroughRevisions,
	translateWordPosition,
} from "../book-revisions";
import { SyncBookSchema } from "../sync";
import { CLIENT_SYNC_CAPABILITIES, canReceiveBook } from "../sync-capabilities";

// Old words 0-9 kept, 10-14 deleted, 15-29 kept after 3 inserted words.
const runs = [
	{ from: 0, to: 0, length: 10 },
	{ from: 15, to: 13, length: 15 },
];

describe("translateWordPosition", () => {
	it("moves a word inside an equal run by the run's shift", () => {
		expect(translateWordPosition(runs, 4)).toEqual({ position: 4, exact: true });
		expect(translateWordPosition(runs, 15)).toEqual({ position: 13, exact: true });
		expect(translateWordPosition(runs, 29)).toEqual({ position: 27, exact: true });
	});

	it("snaps a deleted word to the nearest surviving one and flags it", () => {
		expect(translateWordPosition(runs, 11)).toEqual({ position: 9, exact: false });
		expect(translateWordPosition(runs, 14)).toEqual({ position: 13, exact: false });
	});

	it("snaps before the first run and after the last", () => {
		const late = [{ from: 5, to: 2, length: 3 }];
		expect(translateWordPosition(late, 0)).toEqual({ position: 2, exact: false });
		expect(translateWordPosition(late, 50)).toEqual({ position: 4, exact: false });
		expect(translateWordPosition([], 7)).toEqual({ position: 0, exact: false });
	});
});

describe("translateThroughRevisions", () => {
	it("chains maps oldest first and stays inexact once a step snapped", () => {
		const second = [{ from: 0, to: 100, length: 30 }];
		expect(translateThroughRevisions([{ runs }, { runs: second }], 20)).toEqual({
			position: 118,
			exact: true,
		});
		expect(translateThroughRevisions([{ runs }, { runs: second }], 12)).toEqual({
			position: 113,
			exact: false,
		});
		expect(translateThroughRevisions([], 12)).toEqual({ position: 12, exact: true });
	});
});

describe("BookRevisionMapSchema", () => {
	it("accepts ascending runs and rejects overlap on either side", () => {
		expect(BookRevisionMapSchema.safeParse({ fromRev: 1, runs }).success).toBe(true);
		const overlapOld = [
			{ from: 0, to: 0, length: 10 },
			{ from: 9, to: 20, length: 2 },
		];
		const overlapNew = [
			{ from: 0, to: 0, length: 10 },
			{ from: 20, to: 5, length: 2 },
		];
		expect(BookRevisionMapSchema.safeParse({ fromRev: 1, runs: overlapOld }).success).toBe(false);
		expect(BookRevisionMapSchema.safeParse({ fromRev: 1, runs: overlapNew }).success).toBe(false);
		expect(
			BookRevisionMapSchema.safeParse({ fromRev: 1, runs: [{ from: 0, to: 0, length: 0 }] })
				.success,
		).toBe(false);
	});

	it("rides on a pushed book, whose revision starts at 1", () => {
		const book = {
			bookId: "abcd1234",
			title: "T",
			author: null,
			fileSize: null,
			wordCount: null,
			wordPosition: 0,
			updatedAt: 1,
		};
		expect(
			SyncBookSchema.safeParse({ ...book, contentRev: 2, revisionMap: { fromRev: 1, runs } })
				.success,
		).toBe(true);
		expect(SyncBookSchema.safeParse({ ...book, contentRev: 0 }).success).toBe(false);
	});
});

describe("book-revisions capability", () => {
	it("withholds a book past its first revision from every current build", () => {
		const caps = new Set<string>(CLIENT_SYNC_CAPABILITIES);
		expect(canReceiveBook({ contentRev: 1 }, caps)).toBe(true);
		expect(canReceiveBook({ contentRev: 2 }, caps)).toBe(false);
		expect(canReceiveBook({ contentRev: 2 }, new Set([...caps, "book-revisions"]))).toBe(true);
	});
});
