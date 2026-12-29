import { type SyncBook, SyncBookSchema, wordPos } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import type { Book } from "../../db/schema";
import { buildBookMergeUpdate, finishToAdopt } from "../book-merge";
import { lastReadBackfill, seededLastRead } from "../index";

function makeLocal(overrides: Partial<Book> = {}): Book {
	return {
		id: "deadbeef",
		title: "Local title",
		author: "Local author",
		fileFormat: "txt",
		filePath: null,
		originalSha256: null,
		originalFormat: null,
		positionUnit: "word",
		sourceSha256: null,
		sourceSize: null,
		sourceReplaced: false,
		sourceConnectorId: null,
		sourcePath: null,
		placeUpdatedAt: 0,
		mergedInto: null,
		pageOptions: null,
		pageOptionsUpdatedAt: 0,
		customCoverUpdatedAt: 0,
		importerVersion: null,
		upgradeImporterVersion: null,
		isCopy: false,
		copyConnectorId: null,
		copyPath: null,
		copyOwnerId: null,
		copyConnectorLabel: null,
		copyPlaceWithheld: false,
		size: 0,
		wordPosition: wordPos(10),
		wordCount: 100,
		isActive: false,
		addedAt: 1000,
		updatedAt: 1000,
		metadataUpdatedAt: 1000,
		seriesName: null,
		seriesIndex: null,
		seriesVolume: null,
		seriesUpdatedAt: 0,
		lastRead: null,
		finishedAt: null,
		finishedUpdatedAt: 0,
		firstSittingAt: null,
		description: "Local description",
		language: "en",
		status: "reading",
		rating: 3,
		review: "Local review",
		tags: '["local"]',
		hideFromProfile: false,
		tokenizerVersion: 1,
		contentRev: 1,
		contentHash: null,
		originKey: null,
		source: null,
		catalogId: null,
		sourceUrl: null,
		deleted: false,
		seriesId: null,
		chapterIndex: null,
		chapterSourceUrl: null,
		chapterStatus: "fetched",
		chapterError: null,
		...overrides,
	};
}

/** Ties with makeLocal on both stamps, so every case has to say which gate it
 *  means to open. */
function makeServer(overrides: Partial<SyncBook> = {}): SyncBook {
	return {
		bookId: "deadbeef",
		title: "Local title",
		author: "Local author",
		fileSize: 0,
		wordCount: 100,
		wordPosition: 10,
		chapterStatus: "fetched",
		deleted: false,
		updatedAt: 1000,
		metadataUpdatedAt: 1000,
		...overrides,
	};
}

const METADATA_KEYS = ["description", "language", "status", "rating", "review", "tags"] as const;

describe("buildBookMergeUpdate", () => {
	it("returns null when neither stamp is newer", () => {
		expect(buildBookMergeUpdate(makeLocal(), makeServer())).toBeNull();
		expect(
			buildBookMergeUpdate(
				makeLocal({ updatedAt: 3000, metadataUpdatedAt: 3000 }),
				makeServer({ updatedAt: 2000, metadataUpdatedAt: 2000 }),
			),
		).toBeNull();
	});

	it("applies newer metadata from another device", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({
				metadataUpdatedAt: 2000,
				title: "Edited elsewhere",
				author: "Edited author",
				description: "Edited description",
				language: "de",
				status: "dropped",
				rating: 10,
				review: "Edited review",
				tags: '["scifi","favorites"]',
			}),
		);
		expect(update).toMatchObject({
			title: "Edited elsewhere",
			author: "Edited author",
			description: "Edited description",
			language: "de",
			status: "dropped",
			rating: 10,
			review: "Edited review",
			tags: '["scifi","favorites"]',
			metadataUpdatedAt: 2000,
		});
	});

	it("writes an explicit clear", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({ metadataUpdatedAt: 2000, rating: null, tags: null }),
		);
		expect(update).toMatchObject({ rating: null, tags: null });
	});

	// A client built before these columns existed omits them entirely. Absent is
	// not "cleared": treating it as such would wipe metadata every time an older
	// device pushed a newer reading position.
	it("leaves metadata alone when the payload omits it", () => {
		const legacyPayload = SyncBookSchema.parse({
			bookId: "deadbeef",
			title: "Local title",
			author: "Local author",
			fileSize: 0,
			wordCount: 100,
			wordPosition: 42,
			updatedAt: 2000,
		});
		const update = buildBookMergeUpdate(makeLocal(), legacyPayload);
		expect(update?.wordPosition).toBe(42);
		for (const key of METADATA_KEYS) expect(update).not.toHaveProperty(key);
	});
});

// The add date is a fact about the book rather than a revision of it, so it
// merges on its own value. A device that restored the library carries the
// pushing device's clock in `added_at`, and has to be able to recover the
// original from a device that still holds it.
describe("buildBookMergeUpdate: the hide-from-profile flag", () => {
	it("applies a newer flag from another device", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({ hideFromProfile: true, metadataUpdatedAt: 2000 }),
		);
		expect(update?.hideFromProfile).toBe(true);
	});

	it("leaves the flag alone when the payload omits it", () => {
		const update = buildBookMergeUpdate(makeLocal(), makeServer({ metadataUpdatedAt: 2000 }));
		expect(update?.hideFromProfile).toBeUndefined();
	});
});

describe("buildBookMergeUpdate: the add date merges earliest-wins", () => {
	it("adopts an earlier add date even when neither stamp is newer", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ addedAt: 5000 }),
			makeServer({ addedAt: 1000 }),
		);
		expect(update).toEqual({ addedAt: 1000 });
	});

	it("ignores a later one", () => {
		expect(
			buildBookMergeUpdate(makeLocal({ addedAt: 1000 }), makeServer({ addedAt: 5000 })),
		).toBeNull();
	});

	it("ignores a payload that does not carry the field", () => {
		expect(buildBookMergeUpdate(makeLocal({ addedAt: 5000 }), makeServer())).toBeNull();
	});

	it("converges whichever device pulls first", () => {
		const first = buildBookMergeUpdate(makeLocal({ addedAt: 5000 }), makeServer({ addedAt: 1000 }));
		const second = buildBookMergeUpdate(
			makeLocal({ addedAt: first?.addedAt ?? 5000 }),
			makeServer({ addedAt: 1000 }),
		);
		expect(first?.addedAt).toBe(1000);
		expect(second).toBeNull();
	});

	it("does not move a revision stamp on its own", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ addedAt: 5000 }),
			makeServer({ addedAt: 1000 }),
		);
		expect(update).not.toHaveProperty("updatedAt");
		expect(update).not.toHaveProperty("metadataUpdatedAt");
		expect(update).not.toHaveProperty("wordPosition");
	});
});

// `updated_at` is the reading position's revision and nothing else, because
// every released build reads it that way and adopts the server's position
// whenever it is higher. The reader-editable fields carry their own stamp.
describe("buildBookMergeUpdate: the two gates are independent", () => {
	it("does not touch the position when only metadata is newer", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ wordPosition: wordPos(5000), lastRead: 900 }),
			makeServer({ wordPosition: 10, metadataUpdatedAt: 2000, rating: 10 }),
		);
		expect(update?.rating).toBe(10);
		expect(update).not.toHaveProperty("wordPosition");
		expect(update).not.toHaveProperty("lastRead");
		expect(update).not.toHaveProperty("updatedAt");
	});

	// The regression this whole split exists for, from the far side: a metadata
	// edit must never present itself to anyone as a newer reading position.
	it("ignores a metadata edit that leaves the position stamp alone", () => {
		const local = makeLocal({ wordPosition: wordPos(5000), updatedAt: 2000 });
		const update = buildBookMergeUpdate(
			local,
			makeServer({ wordPosition: 100, updatedAt: 2000, metadataUpdatedAt: 3000, rating: 8 }),
		);
		expect(update?.rating).toBe(8);
		expect(update).not.toHaveProperty("wordPosition");
	});

	it("does not touch metadata when only the position is newer", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({ wordPosition: 50, updatedAt: 3000, rating: 10 }),
		);
		expect(update?.wordPosition).toBe(50);
		expect(update?.updatedAt).toBe(3000);
		expect(update?.lastRead).toBe(3000);
		for (const key of METADATA_KEYS) expect(update).not.toHaveProperty(key);
	});

	it("applies both when both are newer", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({ wordPosition: 50, updatedAt: 3000, metadataUpdatedAt: 3000, rating: 10 }),
		);
		expect(update?.wordPosition).toBe(50);
		expect(update?.rating).toBe(10);
	});

	// `commitChapter` moves lastRead without the position, so the server's
	// revision can trail ours. Regressing it re-sorts the library by recency.
	it("never moves lastRead backwards", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ lastRead: 9000 }),
			makeServer({ wordPosition: 30, updatedAt: 5000 }),
		);
		expect(update?.wordPosition).toBe(30);
		expect(update?.lastRead).toBe(9000);
	});

	it("falls back to the row revision when the payload carries no metadata stamp", () => {
		const legacy = makeServer({ updatedAt: 4000, rating: 10 });
		delete legacy.metadataUpdatedAt;
		const update = buildBookMergeUpdate(makeLocal(), legacy);
		expect(update?.rating).toBe(10);
		expect(update?.metadataUpdatedAt).toBe(4000);
	});

	it("refreshes wordCount alongside a newer position", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ wordCount: 100 }),
			makeServer({ wordPosition: 50, wordCount: 250, updatedAt: 3000 }),
		);
		expect(update?.wordCount).toBe(250);
	});
});

describe("buildBookMergeUpdate: the book series merges on its own revision", () => {
	it("applies a newer series, even when the metadata stamp is older", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ seriesName: "Old", seriesIndex: 1, seriesUpdatedAt: 1000 }),
			makeServer({
				metadataUpdatedAt: 500,
				seriesName: "Dune",
				seriesIndex: 2.5,
				seriesUpdatedAt: 2000,
			}),
		);
		expect(update).toEqual({ seriesName: "Dune", seriesIndex: 2.5, seriesUpdatedAt: 2000 });
	});

	it("carries the volume with a newer series, and leaves it to a server that never sent one", () => {
		const local = makeLocal({ seriesName: "X-Men", seriesVolume: "1963", seriesUpdatedAt: 1000 });
		const withVolume = { seriesName: "X-Men", seriesIndex: 1, seriesUpdatedAt: 2000 };
		expect(
			buildBookMergeUpdate(local, makeServer({ ...withVolume, seriesVolume: "2013" }))
				?.seriesVolume,
		).toBe("2013");
		expect(buildBookMergeUpdate(local, makeServer(withVolume))).not.toHaveProperty("seriesVolume");
	});

	it("applies a newer clear", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ seriesName: "Dune", seriesIndex: 1, seriesUpdatedAt: 1000 }),
			makeServer({ seriesName: null, seriesIndex: null, seriesUpdatedAt: 2000 }),
		);
		expect(update).toEqual({ seriesName: null, seriesIndex: null, seriesUpdatedAt: 2000 });
	});

	it("keeps the local series against an older or equal revision", () => {
		const local = makeLocal({ seriesName: "Dune", seriesIndex: 1, seriesUpdatedAt: 2000 });
		expect(
			buildBookMergeUpdate(local, makeServer({ seriesName: "X", seriesUpdatedAt: 1500 })),
		).toBeNull();
		expect(
			buildBookMergeUpdate(local, makeServer({ seriesName: "X", seriesUpdatedAt: 2000 })),
		).toBeNull();
	});

	it("keeps the local series when the server row has no series fields", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ seriesName: "Dune", seriesIndex: 1, seriesUpdatedAt: 1000 }),
			makeServer({ metadataUpdatedAt: 3000, status: "finished" }),
		);
		expect(update).not.toHaveProperty("seriesName");
		expect(update).not.toHaveProperty("seriesIndex");
		expect(update).not.toHaveProperty("seriesUpdatedAt");
	});

	it("does not touch the series when only the metadata is newer", () => {
		const update = buildBookMergeUpdate(
			makeLocal({ seriesName: "Dune", seriesUpdatedAt: 2000 }),
			makeServer({ metadataUpdatedAt: 3000, seriesName: "Stale", seriesUpdatedAt: 1000 }),
		);
		expect(update).not.toHaveProperty("seriesName");
	});
});

describe("seededLastRead", () => {
	it("dates a book read elsewhere to when its position last moved", () => {
		expect(seededLastRead({ wordPosition: 120, updatedAt: 5000 })).toBe(5000);
	});
});

describe("lastReadBackfill", () => {
	const readElsewhere = { wordPosition: 120, updatedAt: 5000 };

	it("fills a row pulled before seeding existed", () => {
		expect(lastReadBackfill({ lastRead: null }, readElsewhere, null)).toBe(5000);
	});

	it("leaves a row that already has a last read", () => {
		expect(lastReadBackfill({ lastRead: 9000 }, readElsewhere, null)).toBeNull();
	});

	it("still fills a row whose merge only touches metadata", () => {
		expect(lastReadBackfill({ lastRead: null }, readElsewhere, { title: "Edited" })).toBe(5000);
	});

	it("leaves it to the merge when this pull moves the position", () => {
		expect(lastReadBackfill({ lastRead: null }, readElsewhere, { lastRead: 5000 })).toBeNull();
	});

	it("does nothing for a book never read anywhere", () => {
		expect(
			lastReadBackfill({ lastRead: null }, { wordPosition: 0, updatedAt: 5000 }, null),
		).toBeNull();
	});
});

describe("a server position past the end of the text", () => {
	it("is not taken, nor clamped, while the rest of the row still merges", () => {
		const update = buildBookMergeUpdate(
			makeLocal(),
			makeServer({ updatedAt: 2000, metadataUpdatedAt: 2000, wordPosition: 101, rating: 8 }),
		);
		expect(update).not.toHaveProperty("wordPosition");
		expect(update).not.toHaveProperty("updatedAt");
		expect(update).not.toHaveProperty("lastRead");
		expect(update).toMatchObject({ rating: 8 });
	});

	it("is measured against the server's own count when it has one", () => {
		expect(
			buildBookMergeUpdate(
				makeLocal(),
				makeServer({ updatedAt: 2000, wordPosition: 150, wordCount: 200 }),
			),
		).toMatchObject({ wordPosition: 150, wordCount: 200 });
		expect(
			buildBookMergeUpdate(
				makeLocal(),
				makeServer({ updatedAt: 2000, wordPosition: 150, wordCount: 120 }),
			),
		).toBeNull();
	});

	it("still lands at the very end of the book, and on a book nothing counted yet", () => {
		expect(
			buildBookMergeUpdate(makeLocal(), makeServer({ updatedAt: 2000, wordPosition: 100 })),
		).toMatchObject({ wordPosition: 100 });
		expect(
			buildBookMergeUpdate(
				makeLocal({ wordCount: 0 }),
				makeServer({ updatedAt: 2000, wordPosition: 5000, wordCount: null }),
			),
		).toMatchObject({ wordPosition: 5000 });
	});
});

describe("the storage place a book came from, on merge", () => {
	const pair = { sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" };

	it("fills a book that has none, as a pair", () => {
		expect(buildBookMergeUpdate(makeLocal(), makeServer(pair))).toMatchObject(pair);
		expect(
			buildBookMergeUpdate(makeLocal(), makeServer({ sourceConnectorId: "c0ffee01" })),
		).toBeNull();
	});

	it("never re-points a book that has one", () => {
		const local = makeLocal({ sourceConnectorId: "c0ffee02", sourcePath: "old/1.cbz" });
		expect(buildBookMergeUpdate(local, makeServer(pair))).toBeNull();
	});

	it("never takes a copy's place in its owner's storage as the book's own", () => {
		expect(buildBookMergeUpdate(makeLocal({ isCopy: true }), makeServer(pair))).toBeNull();
		expect(buildBookMergeUpdate(makeLocal(), { ...makeServer(pair), isCopy: true })).toBeNull();
	});

	it("takes a newer move from another device, re-pointing or clearing the pair (LESE-397.3)", () => {
		const local = makeLocal({ ...pair, placeUpdatedAt: 100 });
		const moved = { sourceConnectorId: "c0ffee02", sourcePath: "books/1.cbz" };
		expect(
			buildBookMergeUpdate(local, makeServer({ ...moved, placeUpdatedAt: 200 })),
		).toMatchObject({ ...moved, placeUpdatedAt: 200 });
		expect(
			buildBookMergeUpdate(
				local,
				makeServer({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 200 }),
			),
		).toMatchObject({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 200 });
	});

	it("keeps this device's own newer or equal move over the server's", () => {
		const local = makeLocal({ ...pair, placeUpdatedAt: 300 });
		const moved = { sourceConnectorId: "c0ffee02", sourcePath: "books/1.cbz" };
		expect(buildBookMergeUpdate(local, makeServer({ ...moved, placeUpdatedAt: 300 }))).toBeNull();
		expect(buildBookMergeUpdate(local, makeServer({ ...moved, placeUpdatedAt: 200 }))).toBeNull();
		expect(
			buildBookMergeUpdate(
				makeLocal({ isCopy: true }),
				makeServer({ ...moved, placeUpdatedAt: 900 }),
			),
		).toBeNull();
	});

	it("keeps a pair a move cleared against an older or unversioned server pair", () => {
		const cleared = makeLocal({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 300 });
		expect(buildBookMergeUpdate(cleared, makeServer(pair))).toBeNull();
		expect(buildBookMergeUpdate(cleared, makeServer({ ...pair, placeUpdatedAt: 200 }))).toBeNull();
		expect(buildBookMergeUpdate(cleared, makeServer({ ...pair, placeUpdatedAt: 300 }))).toBeNull();
	});
});

describe("finishToAdopt (LESE-327)", () => {
	const local = (finishedAt: number | null, finishedUpdatedAt: number) => ({
		finishedAt,
		finishedUpdatedAt,
	});

	it("takes another device's newer finish, and its newer Mark as not finished", () => {
		expect(finishToAdopt(local(null, 100), { finishedAt: 500, finishedUpdatedAt: 200 })).toEqual({
			finishedAt: 500,
			finishedUpdatedAt: 200,
		});
		expect(finishToAdopt(local(500, 200), { finishedAt: null, finishedUpdatedAt: 300 })).toEqual({
			finishedAt: null,
			finishedUpdatedAt: 300,
		});
	});

	it("ignores an older revision, a finish or an undo", () => {
		expect(finishToAdopt(local(null, 300), { finishedAt: 500, finishedUpdatedAt: 200 })).toBeNull();
		expect(finishToAdopt(local(500, 300), { finishedAt: null, finishedUpdatedAt: 200 })).toBeNull();
	});

	it("at an equal revision only fills a finish this device lacks", () => {
		expect(finishToAdopt(local(null, 0), { finishedAt: 500, finishedUpdatedAt: 0 })).toEqual({
			finishedAt: 500,
			finishedUpdatedAt: 0,
		});
		expect(finishToAdopt(local(500, 200), { finishedAt: null, finishedUpdatedAt: 200 })).toBeNull();
		expect(finishToAdopt(local(500, 200), { finishedAt: 500, finishedUpdatedAt: 200 })).toBeNull();
	});

	it("reads a server without the finish revision as revision 0", () => {
		expect(finishToAdopt(local(null, 0), {})).toBeNull();
		expect(finishToAdopt(local(500, 200), {})).toBeNull();
	});
});

describe("buildBookMergeUpdate: the custom cover merges on its own revision", () => {
	const PICTURE = "data:image/webp;base64,UklGRhAAAABXRUJQVlA4IA==";

	it("takes a newer picture or reset", () => {
		const local = makeLocal({ customCoverUpdatedAt: 1000 });
		expect(
			buildBookMergeUpdate(local, makeServer({ customCover: PICTURE, customCoverUpdatedAt: 2000 })),
		).toMatchObject({ customCover: PICTURE, customCoverUpdatedAt: 2000 });
		expect(
			buildBookMergeUpdate(
				makeLocal({ customCoverUpdatedAt: 1000 }),
				makeServer({ customCover: null, customCoverUpdatedAt: 2000 }),
			),
		).toMatchObject({ customCover: null, customCoverUpdatedAt: 2000 });
	});

	it("keeps the local cover against an older, equal or missing revision", () => {
		const local = makeLocal({ customCoverUpdatedAt: 2000 });
		expect(
			buildBookMergeUpdate(local, makeServer({ customCover: null, customCoverUpdatedAt: 2000 })),
		).toBeNull();
		expect(
			buildBookMergeUpdate(local, makeServer({ customCover: null, customCoverUpdatedAt: 1500 })),
		).toBeNull();
		expect(buildBookMergeUpdate(local, makeServer({ metadataUpdatedAt: 3000 }))).not.toHaveProperty(
			"customCover",
		);
	});
});

describe("a page book that took on a replaced file (LESE-437)", () => {
	const pageRow = (overrides: Partial<Book> = {}) =>
		makeLocal({ positionUnit: "page", fileFormat: "cbz", ...overrides });
	const old = "a".repeat(64);

	it("never takes the old file's fingerprint back", () => {
		const server = makeServer({ positionUnit: "page", sourceSha256: old });
		expect(buildBookMergeUpdate(pageRow({ sourceReplaced: true }), server)).toBeNull();
	});

	it("keeps its count and place over the server's row of the old file", () => {
		const local = pageRow({
			sourceReplaced: true,
			wordCount: 8_000,
			wordPosition: wordPos(7_000),
			updatedAt: makeLocal().updatedAt + 1,
		});
		const server = makeServer({
			positionUnit: "page",
			wordCount: 12_000,
			wordPosition: 11_300,
			sourceSha256: old,
			updatedAt: makeLocal().updatedAt,
		});
		const update = buildBookMergeUpdate(local, server) ?? {};
		expect(update).not.toHaveProperty("wordCount");
		expect(update).not.toHaveProperty("wordPosition");
		expect(update).not.toHaveProperty("sourceSha256");
	});
});
