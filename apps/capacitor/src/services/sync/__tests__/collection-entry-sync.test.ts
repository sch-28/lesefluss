import {
	COLLECTION_ENTRIES_PUSH_MAX,
	SyncCollectionEntrySchema,
	SyncPayloadSchema,
} from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { planEntryLinks } from "../../collection-entries";
import type { Collection, CollectionBook, CollectionEntry } from "../../db/schema";
import {
	buildCollectionEntryMerge,
	buildCollectionMerge,
	collectionBookToSync,
	collectionEntryToSync,
	pushableCollectionEntries,
} from "../collection-sync";

const SHA = "a".repeat(64);

function entry(overrides: Partial<CollectionEntry> = {}): CollectionEntry {
	return {
		id: "e000000000000001",
		collectionId: "c1",
		title: "Dune",
		author: null,
		bookSeriesName: null,
		bookSeriesNumber: null,
		bookSeriesVolume: null,
		seriesIndex: null,
		position: null,
		sourceSha256: null,
		linkedBookId: null,
		deleted: false,
		createdAt: 1_000,
		updatedAt: 1_000,
		...overrides,
	};
}

const shelf: Collection = {
	id: "c1",
	name: "Shelf",
	sortOrder: 1,
	ordered: true,
	seriesKey: null,
	view: null,
	display: null,
	description: null,
	coverBookId: null,
	coverImage: null,
	sourceConnectorId: null,
	sourcePath: null,
	watched: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
};

const book = (id: string, addedAt: number, sourceSha256: string | null = SHA) => ({
	id,
	addedAt,
	sourceSha256,
	seriesName: null,
	seriesIndex: null,
	seriesVolume: null,
});

describe("collection entries on the wire", () => {
	it("round-trips every field", () => {
		const row = entry({
			author: "Frank Herbert",
			bookSeriesName: "Dune",
			bookSeriesNumber: 1,
			bookSeriesVolume: "1965",
			seriesIndex: 4,
			position: 0.25,
			sourceSha256: SHA,
		});
		const wire = collectionEntryToSync(row);
		expect(SyncCollectionEntrySchema.parse(wire)).toEqual(wire);
		expect(buildCollectionEntryMerge([], [wire]).entries).toEqual([row]);
	});

	it("rejects malformed rows without failing the rest", () => {
		const good = collectionEntryToSync(entry());
		const merge = buildCollectionEntryMerge(
			[],
			[good, { ...good, entryId: "x" }, { ...good, title: " " }, { ...good, sourceSha256: "zz" }],
		);
		expect(merge.entries).toHaveLength(1);
		expect(merge.rejected).toBe(3);
	});

	it("keeps the newer copy on either side", () => {
		const mine = entry({ title: "Mine", updatedAt: 2_000 });
		const older = collectionEntryToSync(entry({ title: "Older", updatedAt: 1_500 }));
		const newer = collectionEntryToSync(entry({ title: "Newer", updatedAt: 2_500 }));
		expect(buildCollectionEntryMerge([mine], [older]).entries).toEqual([]);
		expect(buildCollectionEntryMerge([mine], [newer]).entries[0]?.title).toBe("Newer");
	});

	it("pushes tombstones, newest first, within the server's cap", () => {
		const rows = [
			entry({ id: "e000000000000001", updatedAt: 1 }),
			entry({ id: "e000000000000002", updatedAt: 3, deleted: true, linkedBookId: "aaaaaaaa" }),
			entry({ id: "e000000000000003", title: "", updatedAt: 2 }),
		];
		const pushed = pushableCollectionEntries(rows);
		expect(pushed.collectionEntries.map((e) => e.entryId)).toEqual([
			"e000000000000002",
			"e000000000000001",
		]);
		expect(pushed.rejected).toBe(1);
		const payload = SyncPayloadSchema.parse({
			books: [],
			settings: null,
			collectionEntries: pushed.collectionEntries,
		});
		expect(payload.collectionEntries).toHaveLength(2);
		const over = Array.from({ length: COLLECTION_ENTRIES_PUSH_MAX + 1 }, (_, i) =>
			collectionEntryToSync(entry({ id: i.toString(16).padStart(16, "0") })),
		);
		expect(
			SyncPayloadSchema.safeParse({ books: [], settings: null, collectionEntries: over }).success,
		).toBe(false);
	});
});

describe("two devices resolving the same entry", () => {
	it("pick the same book and converge on one member", () => {
		const input = {
			entries: [entry({ sourceSha256: SHA, seriesIndex: 2 })],
			collections: [shelf],
			memberships: [] as CollectionBook[],
			books: [book("bbbbbbbb", 20), book("aaaaaaaa", 10), book("cccccccc", 10)],
		};
		const onA = planEntryLinks(input);
		const onB = planEntryLinks({ ...input, books: [...input.books].reverse() });
		expect(onA).toEqual(onB);
		expect(onA).toEqual([
			{
				entryId: "e000000000000001",
				collectionId: "c1",
				bookId: "aaaaaaaa",
				join: true,
				seriesIndex: 2,
				position: null,
			},
		]);

		const memberA: CollectionBook = {
			collectionId: "c1",
			bookId: "aaaaaaaa",
			seriesIndex: 2,
			position: null,
			deleted: false,
			updatedAt: 5_000,
		};
		const memberB = { ...memberA, updatedAt: 5_001 };
		const merged = buildCollectionMerge(
			{ collections: [shelf], collectionBooks: [memberA] },
			{ collections: [], collectionBooks: [collectionBookToSync(memberB)] },
		);
		expect(merged.collectionBooks).toEqual([memberB]);
	});

	it("an entry the other device already linked is not linked again", () => {
		const linked = entry({ deleted: true, linkedBookId: "aaaaaaaa", sourceSha256: SHA });
		expect(
			planEntryLinks({
				entries: [linked],
				collections: [shelf],
				memberships: [],
				books: [book("aaaaaaaa", 1)],
			}),
		).toEqual([]);
	});

	it("two entries for the same book join it once", () => {
		const links = planEntryLinks({
			entries: [
				entry({ id: "e000000000000001", sourceSha256: SHA }),
				entry({ id: "e000000000000002", sourceSha256: SHA }),
			],
			collections: [shelf],
			memberships: [],
			books: [book("aaaaaaaa", 1)],
		});
		expect(links.map((l) => l.join)).toEqual([true, false]);
	});

	it("a membership tombstone older than the entry does not block the link", () => {
		const links = planEntryLinks({
			entries: [entry({ sourceSha256: SHA, updatedAt: 2_000 })],
			collections: [shelf],
			memberships: [
				{
					collectionId: "c1",
					bookId: "aaaaaaaa",
					seriesIndex: null,
					position: null,
					deleted: true,
					updatedAt: 1_000,
				},
			],
			books: [book("aaaaaaaa", 1)],
		});
		expect(links[0]?.join).toBe(true);
	});
});
