// @vitest-environment node
import { COLLECTION_SHARE_ENTRIES_MAX, collectionShareMatcher } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { CollectionSlot } from "../../../pages/library/ordered-collection";
import { makeBook } from "../../../test/book-fixture";
import type { CollectionEntry } from "../../db/schema";
import { resolveSharedPlaces, sharedEntriesOf } from "../collection-share-copy";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const KEY = "5c".repeat(32);

const bookSlot = (
	title: string,
	index: number | null,
	sourceSha256: string | null,
): CollectionSlot => {
	const book = makeBook({ id: title, title, sourceSha256, filePath: "/files/secret-name.cbz" });
	return {
		kind: "book",
		row: { book, seriesIndex: index, position: null, shownIndex: index },
		index,
	};
};
const entrySlot = (title: string, index: number | null, sourceSha256: string | null = null) =>
	({
		kind: "entry",
		entry: { id: title, title, sourceSha256 } as CollectionEntry,
		index,
	}) satisfies CollectionSlot;

describe("sharedEntriesOf", () => {
	it("sends each place's title, number and file hash, in the shown order, and nothing else", () => {
		const entries = sharedEntriesOf([
			bookSlot("One", 1, SHA_A),
			entrySlot("Two", 2, SHA_B),
			{ kind: "gap", index: 3 },
			bookSlot("Four", 4, null),
			entrySlot("  Loose  ", null),
		]);
		expect(entries).toEqual([
			{ title: "One", number: 1, sourceSha256: SHA_A },
			{ title: "Two", number: 2, sourceSha256: SHA_B },
			{ title: "Four", number: 4, sourceSha256: null },
			{ title: "Loose", number: null, sourceSha256: null },
		]);
	});

	it("drops a hash the server would refuse instead of failing the whole share", () => {
		expect(sharedEntriesOf([bookSlot("One", 1, "NOT-A-HASH")])).toEqual([
			{ title: "One", number: 1, sourceSha256: null },
		]);
	});

	it("has nothing to send for an empty or oversized list", () => {
		expect(sharedEntriesOf([])).toBeNull();
		expect(sharedEntriesOf([{ kind: "gap", index: 1 }])).toBeNull();
		const many = Array.from({ length: COLLECTION_SHARE_ENTRIES_MAX + 1 }, (_, i) =>
			entrySlot(`e${i}`, i + 1),
		);
		expect(sharedEntriesOf(many)).toBeNull();
	});
});

describe("sharedEntriesOf with storage places", () => {
	const OWN = "a1b2c3d4";
	const placed = (title: string, over: Parameters<typeof makeBook>[0] = {}): CollectionSlot => ({
		kind: "book",
		row: {
			book: makeBook({
				id: title,
				title,
				positionUnit: "page",
				sourceConnectorId: OWN,
				sourcePath: `comics/${title}.cbz`,
				...over,
			}),
			seriesIndex: 1,
			position: null,
			shownIndex: 1,
		},
		index: 1,
	});

	it("sends no place unless the sender includes them", () => {
		expect(sharedEntriesOf([placed("One")])?.[0]).not.toHaveProperty("storage");
	});

	it("sends a book's connection and path from her own connections, and nothing else of it", () => {
		const [entry] = sharedEntriesOf([placed("One")], new Set([OWN])) ?? [];
		expect(entry?.storage).toEqual({ connectorId: OWN, path: "comics/One.cbz" });
		expect(Object.keys(entry?.storage ?? {}).sort()).toEqual(["connectorId", "path"]);
	});

	it("leaves out a place in a connection shared with her, a copy's place, a text book and a path the server refuses", () => {
		const entries = sharedEntriesOf(
			[
				placed("Theirs", { sourceConnectorId: "99887766" }),
				placed("Copy", { isCopy: true }),
				placed("Text", { positionUnit: "word" }),
				placed("Escape", { sourcePath: "comics/../secret.cbz" }),
				placed("Address", { sourcePath: "https://host/x.cbz" }),
				entrySlot("Entry", 6),
			],
			new Set([OWN]),
		);
		expect(entries?.every((e) => !("storage" in e))).toBe(true);
	});
});

describe("resolveSharedPlaces", () => {
	it("links the reader's own book of the same file and leaves the rest without a book", async () => {
		const digest = await collectionShareMatcher(KEY);
		const places = await resolveSharedPlaces(
			{
				key: KEY,
				entries: [
					{ title: "One", number: 1, matchKey: await digest(SHA_A) },
					{ title: "Two", number: 2, matchKey: await digest(SHA_B) },
					{ title: "Three", number: 3, matchKey: null },
				],
			},
			[
				{ id: "mine-a", sourceSha256: SHA_A.toUpperCase() },
				{ id: "other", sourceSha256: "c".repeat(64) },
			],
		);
		expect(places).toEqual([
			{ title: "One", number: 1, bookId: "mine-a" },
			{ title: "Two", number: 2, bookId: null },
			{ title: "Three", number: 3, bookId: null },
		]);
	});

	it("matches nothing with another share's key", async () => {
		const other = await collectionShareMatcher("6d".repeat(32));
		const places = await resolveSharedPlaces(
			{ key: KEY, entries: [{ title: "One", number: 1, matchKey: await other(SHA_A) }] },
			[{ id: "mine-a", sourceSha256: SHA_A }],
		);
		expect(places[0]?.bookId).toBeNull();
	});
});
