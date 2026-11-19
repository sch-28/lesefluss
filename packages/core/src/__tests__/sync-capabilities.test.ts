import { describe, expect, it } from "vitest";
import { SyncBookSchema } from "../sync";
import {
	CLIENT_SYNC_CAPABILITIES,
	canReceiveBook,
	formatHaveRevs,
	formatSyncCapabilities,
	parseHaveRevs,
	parseSyncCapabilities,
} from "../sync-capabilities";

describe("parseSyncCapabilities", () => {
	it("reads a missing header, as every client up to 2.2 sends, as no capabilities", () => {
		expect(parseSyncCapabilities(null)).toEqual(new Set());
		expect(parseSyncCapabilities(undefined)).toEqual(new Set());
		expect(parseSyncCapabilities("")).toEqual(new Set());
	});

	it("splits on commas, trims and lowercases", () => {
		expect(parseSyncCapabilities(" Tokenizer:V2 , other ")).toEqual(
			new Set(["tokenizer:v2", "other"]),
		);
	});

	it("drops malformed entries and ignores an oversized header", () => {
		expect(parseSyncCapabilities("tokenizer:v2,bad entry,<x>,")).toEqual(new Set(["tokenizer:v2"]));
		expect(parseSyncCapabilities(`tokenizer:v2,${"a".repeat(2000)}`)).toEqual(new Set());
	});

	it("round-trips what this build sends", () => {
		expect(CLIENT_SYNC_CAPABILITIES).toContain("tokenizer:v2");
		expect(CLIENT_SYNC_CAPABILITIES).toContain("book-revisions");
		expect(parseSyncCapabilities(formatSyncCapabilities())).toEqual(
			new Set(CLIENT_SYNC_CAPABILITIES),
		);
	});
});

describe("have revisions", () => {
	it("lists only books past the first revision, and reads back what it wrote", () => {
		const header = formatHaveRevs([
			{ id: "aaaa1111", contentRev: 1 },
			{ id: "bbbb2222", contentRev: 3 },
		]);
		expect(header).toBe("bbbb2222@3");
		expect(parseHaveRevs(header)).toEqual(new Map([["bbbb2222", 3]]));
	});

	it("drops malformed, first and out-of-range revisions", () => {
		expect(parseHaveRevs(null)).toEqual(new Map());
		expect(parseHaveRevs("a@1,b@0,c@x,d@10001,@4,e@2@3, f@2 ")).toEqual(new Map([["f", 2]]));
	});
});

describe("canReceiveBook", () => {
	const none = new Set<string>();
	it("lets every client receive a v1 book, and a book that predates the field", () => {
		expect(canReceiveBook({ tokenizerVersion: 1 }, none)).toBe(true);
		expect(canReceiveBook({}, none)).toBe(true);
		expect(canReceiveBook({ tokenizerVersion: null }, none)).toBe(true);
	});

	it("withholds a v2 book from a client that does not list tokenizer:v2", () => {
		expect(canReceiveBook({ tokenizerVersion: 2 }, none)).toBe(false);
		expect(canReceiveBook({ tokenizerVersion: 2 }, new Set(["tokenizer:v3"]))).toBe(false);
		expect(canReceiveBook({ tokenizerVersion: 2 }, new Set(["tokenizer:v2"]))).toBe(true);
	});
});

describe("a pushed tokenizer version", () => {
	const book = {
		bookId: "deadbeef",
		title: "T",
		author: null,
		fileSize: 1,
		wordCount: 1,
		wordPosition: 0,
		updatedAt: 1,
	};
	const accepts = (tokenizerVersion: number) =>
		SyncBookSchema.safeParse({ ...book, tokenizerVersion }).success;

	it("must be one the server can count", () => {
		expect(accepts(1)).toBe(true);
		expect(accepts(2)).toBe(true);
		expect(accepts(3)).toBe(false);
		expect(accepts(0)).toBe(false);
	});
});
