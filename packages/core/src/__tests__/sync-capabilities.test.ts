import { describe, expect, it } from "vitest";
import { originalFormatFor } from "../page-files";
import { SyncBookSchema } from "../sync";
import {
	CLIENT_SYNC_CAPABILITIES,
	canReceiveBook,
	formatHaveRevs,
	formatSyncCapabilities,
	parseHaveRevs,
	parseSyncCapabilities,
	SERVER_SYNC_CAPABILITIES,
	STORAGE_COPIES_CAPABILITY,
	serverMovesPlaces,
	serverReadsAllOriginalFormats,
	serverSharesConnectors,
	serverSharesHighlights,
	serverTakesCollectionEntries,
	serverTakesConnectors,
	serverTakesPageBooks,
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
		expect(CLIENT_SYNC_CAPABILITIES).toContain("book-format:v1");
		// Without it the server sends no customCover or glossary image.
		expect(CLIENT_SYNC_CAPABILITIES).toContain("pictures:v1");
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
		expect(parseHaveRevs(header)).toEqual(new Map([["bbbb2222", { rev: 3, hash: null }]]));
	});

	it("names the text it holds by the start of its content hash", () => {
		const hash = "0123456789abcdef".repeat(4);
		const header = formatHaveRevs([
			{ id: "aaaa1111", contentRev: 1, contentHash: hash },
			{ id: "bbbb2222", contentRev: 2, contentHash: hash },
			{ id: "cccc3333", contentRev: 4, contentHash: null },
		]);
		expect(header).toBe("bbbb2222@2:01234567,cccc3333@4");
		expect(parseHaveRevs(header)).toEqual(
			new Map([
				["bbbb2222", { rev: 2, hash: "01234567" }],
				["cccc3333", { rev: 4, hash: null }],
			]),
		);
	});

	it("names a book at the first revision by its hash only when asked to", () => {
		const hash = "0123456789abcdef".repeat(4);
		const header = formatHaveRevs(
			[
				{ id: "aaaa1111", contentRev: 1, contentHash: hash },
				{ id: "bbbb2222", contentRev: 1, contentHash: hash },
				{ id: "cccc3333", contentRev: 1, contentHash: null },
			],
			new Set(["aaaa1111", "cccc3333"]),
		);
		expect(header).toBe("aaaa1111@1:01234567");
		expect(parseHaveRevs(header)).toEqual(new Map([["aaaa1111", { rev: 1, hash: "01234567" }]]));
	});

	it("drops malformed, first and out-of-range revisions", () => {
		expect(parseHaveRevs(null)).toEqual(new Map());
		expect(parseHaveRevs("a@1,b@0,c@x,d@10001,@4,e@2@3, f@2 ")).toEqual(
			new Map([["f", { rev: 2, hash: null }]]),
		);
		expect(parseHaveRevs("a@2:,b@2:0123,c@2:XYZ12345,d@2:0123456789abcdef0,e@3:abcdef01")).toEqual(
			new Map([
				["d", { rev: 2, hash: "0123456789abcdef0" }],
				["e", { rev: 3, hash: "abcdef01" }],
			]),
		);
	});
});

const OWN_VIEW = { viewerId: "mia", originUserId: "mia", hasStoragePlace: false };

describe("canReceiveBook", () => {
	const none = new Set<string>();
	it("lets every client receive a v1 book, and a book that predates the field", () => {
		expect(canReceiveBook({ tokenizerVersion: 1 }, none, OWN_VIEW)).toBe(true);
		expect(canReceiveBook({}, none, OWN_VIEW)).toBe(true);
		expect(canReceiveBook({ tokenizerVersion: null }, none, OWN_VIEW)).toBe(true);
	});

	it("withholds a v2 book from a client that does not list tokenizer:v2", () => {
		expect(canReceiveBook({ tokenizerVersion: 2 }, none, OWN_VIEW)).toBe(false);
		expect(canReceiveBook({ tokenizerVersion: 2 }, new Set(["tokenizer:v3"]), OWN_VIEW)).toBe(
			false,
		);
		expect(canReceiveBook({ tokenizerVersion: 2 }, new Set(["tokenizer:v2"]), OWN_VIEW)).toBe(true);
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

describe("storage copies", () => {
	const page = { positionUnit: "page" };
	const olderReader = new Set<string>(
		CLIENT_SYNC_CAPABILITIES.filter((cap) => cap !== STORAGE_COPIES_CAPABILITY),
	);
	const view = (originUserId: string, hasStoragePlace: boolean) => ({
		viewerId: "mia",
		originUserId,
		hasStoragePlace,
	});

	it("a copy with a storage place reaches only a client that reads storage copies", () => {
		expect(canReceiveBook(page, olderReader, view("owen", true))).toBe(false);
		expect(canReceiveBook(page, new Set(CLIENT_SYNC_CAPABILITIES), view("owen", true))).toBe(true);
	});

	it("an own storage book or a copy without a place needs nothing more", () => {
		expect(canReceiveBook(page, olderReader, view("mia", true))).toBe(true);
		expect(canReceiveBook(page, olderReader, view("owen", false))).toBe(true);
	});

	it("the client reads storage copies, and the server lists it once", () => {
		expect(CLIENT_SYNC_CAPABILITIES).toContain(STORAGE_COPIES_CAPABILITY);
		expect(
			SERVER_SYNC_CAPABILITIES.filter((cap) => cap === STORAGE_COPIES_CAPABILITY),
		).toHaveLength(1);
	});
});

describe("page books", () => {
	const page = { positionUnit: "page" };

	it("reach only a client that reads page books, and only from a server that takes them", () => {
		expect(canReceiveBook(page, new Set(["book-revisions"]), OWN_VIEW)).toBe(false);
		expect(canReceiveBook(page, new Set(CLIENT_SYNC_CAPABILITIES), OWN_VIEW)).toBe(true);
		expect(canReceiveBook({ positionUnit: "word" }, new Set(), OWN_VIEW)).toBe(true);
		expect(serverTakesPageBooks(undefined)).toBe(false);
		expect(serverTakesPageBooks(["book-revisions"])).toBe(false);
		expect(serverTakesPageBooks(CLIENT_SYNC_CAPABILITIES)).toBe(true);
	});

	it("a kept original's newer formats go only to a peer that reads them", () => {
		expect(serverReadsAllOriginalFormats(undefined)).toBe(false);
		expect(serverReadsAllOriginalFormats(["page-books"])).toBe(false);
		expect(serverReadsAllOriginalFormats(CLIENT_SYNC_CAPABILITIES)).toBe(true);
		expect(originalFormatFor("pdf", false)).toBe("pdf");
		expect(originalFormatFor("fb2", false)).toBeNull();
		expect(originalFormatFor("fbz", true)).toBe("fbz");
		expect(originalFormatFor("exe", true)).toBeNull();
	});

	it("collection entries go only to a server that takes them", () => {
		expect(serverTakesCollectionEntries(undefined)).toBe(false);
		expect(serverTakesCollectionEntries(["page-books"])).toBe(false);
		expect(serverTakesCollectionEntries(CLIENT_SYNC_CAPABILITIES)).toBe(true);
	});

	it("connectors go only to a server that takes them", () => {
		expect(serverTakesConnectors(undefined)).toBe(false);
		expect(serverTakesConnectors(["collection-entries:v1"])).toBe(false);
		expect(serverTakesConnectors(CLIENT_SYNC_CAPABILITIES)).toBe(true);
	});

	it("only the server lists connector sharing", () => {
		expect(serverSharesConnectors(undefined)).toBe(false);
		expect(serverSharesConnectors(CLIENT_SYNC_CAPABILITIES)).toBe(false);
		expect(serverSharesConnectors(SERVER_SYNC_CAPABILITIES)).toBe(true);
		expect(parseSyncCapabilities(SERVER_SYNC_CAPABILITIES.join(","))).toContain(
			"connector-sharing",
		);
	});

	it("only the server lists highlight sharing (LESE-421.1)", () => {
		expect(serverSharesHighlights(undefined)).toBe(false);
		expect(serverSharesHighlights(CLIENT_SYNC_CAPABILITIES)).toBe(false);
		expect(serverSharesHighlights(SERVER_SYNC_CAPABILITIES)).toBe(true);
		expect(parseSyncCapabilities(SERVER_SYNC_CAPABILITIES.join(","))).toContain("highlight-shares");
	});

	it("only the server lists place moves", () => {
		expect(serverMovesPlaces(undefined)).toBe(false);
		expect(serverMovesPlaces(CLIENT_SYNC_CAPABILITIES)).toBe(false);
		expect(serverMovesPlaces(SERVER_SYNC_CAPABILITIES)).toBe(true);
	});

	const entry = {
		bookId: "abcdef01",
		title: "T",
		author: null,
		fileSize: 0,
		wordCount: 3000,
		wordPosition: 1500,
		chapterStatus: "fetched",
		positionUnit: "page",
		updatedAt: 1,
	};

	it("the schema takes a whole-page entry and refuses one shaped like words", () => {
		expect(SyncBookSchema.safeParse(entry).success).toBe(true);
		for (const bad of [
			{ wordCount: 0 },
			{ wordCount: 2500 },
			{ wordPosition: 3001 },
			{ content: "words" },
			{ seriesId: "abcdef02" },
			{ positionUnit: "chapter" },
			{ pageOptions: { direction: "rtl" } },
			{ pageOptions: { direction: "rtl", coverAlone: false, zoom: { level: 2 } } },
			{ sourceSha256: "A".repeat(64) },
			{ originalFormat: "PDF" },
			{ pageOptionsUpdatedAt: -1 },
		]) {
			expect(SyncBookSchema.safeParse({ ...entry, ...bad }).success, JSON.stringify(bad)).toBe(
				false,
			);
		}
	});

	it("leaves a word book's shape to the existing rules", () => {
		expect(
			SyncBookSchema.safeParse({ ...entry, positionUnit: "word", wordCount: 2500 }).success,
		).toBe(true);
	});
});
