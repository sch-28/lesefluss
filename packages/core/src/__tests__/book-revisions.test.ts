import { describe, expect, it } from "vitest";
import {
	BookRevisionMapSchema,
	translateBetweenRevisions,
	translateThroughRevisions,
	translateWordPosition,
} from "../book-revisions";
import { SyncBookSchema } from "../sync";
import {
	CLIENT_SYNC_CAPABILITIES,
	canReceiveBook,
	parseSyncCapabilities,
	requiredSyncCapabilities,
} from "../sync-capabilities";

const OWN_VIEW = { viewerId: "mia", originUserId: "mia", hasStoragePlace: false };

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

	it("snaps a range's start forward and its end backward, so the range never grows", () => {
		expect(translateWordPosition(runs, 11, "forward")).toEqual({ position: 13, exact: false });
		expect(translateWordPosition(runs, 14, "backward")).toEqual({ position: 9, exact: false });
		const late = [{ from: 5, to: 2, length: 3 }];
		expect(translateWordPosition(late, 0, "backward")).toEqual({ position: 2, exact: false });
		expect(translateWordPosition(late, 50, "forward")).toEqual({ position: 4, exact: false });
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

describe("translateBetweenRevisions", () => {
	const second = [{ from: 0, to: 100, length: 30 }];
	const maps = new Map([
		[2, runs],
		[3, second],
	]);

	it("translates forward through every map up to the target revision", () => {
		expect(translateBetweenRevisions(maps, 1, 3, 20)).toEqual({ position: 118, exact: true });
		expect(translateBetweenRevisions(maps, 2, 3, 5)).toEqual({ position: 105, exact: true });
	});

	it("translates backward through the maps read in reverse", () => {
		expect(translateBetweenRevisions(maps, 3, 1, 118)).toEqual({ position: 20, exact: true });
		expect(translateBetweenRevisions(maps, 2, 1, 13)).toEqual({ position: 15, exact: true });
	});

	it("snaps a word the older revision lacks and flags it", () => {
		expect(
			translateBetweenRevisions(new Map([[2, [{ from: 0, to: 3, length: 5 }]]]), 2, 1, 1),
		).toEqual({ position: 0, exact: false });
	});

	it("is the identity on the same revision and null when a map is missing", () => {
		expect(translateBetweenRevisions(new Map(), 2, 2, 7)).toEqual({ position: 7, exact: true });
		expect(translateBetweenRevisions(new Map([[3, second]]), 1, 3, 4)).toBeNull();
		expect(translateBetweenRevisions(new Map([[3, second]]), 3, 1, 4)).toBeNull();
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

	it("rejects a run whose positions could overflow a database integer", () => {
		const parse = (run: { from: number; to: number; length: number }) =>
			BookRevisionMapSchema.safeParse({ fromRev: 1, runs: [run] }).success;
		expect(parse({ from: 2 ** 30, to: 2 ** 30, length: 2 ** 30 })).toBe(true);
		expect(parse({ from: 2 ** 31, to: 0, length: 1 })).toBe(false);
		expect(parse({ from: 0, to: 2 ** 31, length: 1 })).toBe(false);
		expect(parse({ from: 0, to: 0, length: 2 ** 31 })).toBe(false);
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

	it("rejects a book whose counts could overflow a database integer", () => {
		const book = { bookId: "abcd1234", title: "T", author: null, wordPosition: 0, updatedAt: 1 };
		const parse = (fileSize: number, wordCount: number) =>
			SyncBookSchema.safeParse({ ...book, fileSize, wordCount }).success;
		expect(parse(2 ** 31 - 1, 2 ** 31 - 1)).toBe(true);
		expect(parse(2 ** 31, 0)).toBe(false);
		expect(parse(0, 2 ** 31)).toBe(false);
	});
});

describe("book-revisions capability", () => {
	it("withholds a book past its first revision only from a client that cannot take it in", () => {
		const caps = new Set<string>(CLIENT_SYNC_CAPABILITIES);
		expect(canReceiveBook({ contentRev: 2 }, caps, OWN_VIEW)).toBe(true);
		const without = new Set([...caps].filter((c) => c !== "book-revisions"));
		expect(canReceiveBook({ contentRev: 1 }, without, OWN_VIEW)).toBe(true);
		expect(canReceiveBook({ contentRev: 2 }, without, OWN_VIEW)).toBe(false);
	});

	it("lets a client without it receive a book whose later revisions kept the text", () => {
		const none = new Set<string>();
		expect(canReceiveBook({ contentRev: 3, textRev: 1 }, none, OWN_VIEW)).toBe(true);
		expect(canReceiveBook({ contentRev: 3, textRev: 2 }, none, OWN_VIEW)).toBe(false);
		expect(
			canReceiveBook({ contentRev: 3, textRev: 2 }, new Set(["book-revisions"]), OWN_VIEW),
		).toBe(true);
	});

	it("withholds a book past its first revision whose text history is unknown", () => {
		expect(canReceiveBook({ contentRev: 2, textRev: null }, new Set(), OWN_VIEW)).toBe(false);
	});

	it("still sends a 2.2 client, which lists nothing, every v1 book at the first revision", () => {
		const today = { tokenizerVersion: 1, contentRev: 1, textRev: 1 };
		expect(requiredSyncCapabilities(today, OWN_VIEW)).toEqual([]);
		expect(canReceiveBook(today, parseSyncCapabilities(null), OWN_VIEW)).toBe(true);
		expect(canReceiveBook({}, parseSyncCapabilities(undefined), OWN_VIEW)).toBe(true);
	});
});
