// @vitest-environment node
//
// Book upsert merge rules against a real Postgres database. Skipped when
// DATABASE_URL is unset (e.g. CI without a DB) so it never breaks `pnpm test`.
// Run locally with:
//   DATABASE_URL=postgres://postgres:postgres@localhost:5432/rsvp pnpm test sync-book-upsert
import { randomUUID } from "node:crypto";
import type { SyncBook } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialTakedown, syncBookCopy, syncBooks } from "~/db/schema";
import { takenDownBookIds } from "./moderation/takedown";
import {
	bookInsertValues,
	bookUpsertSetFor,
	bookUpsertTarget,
	upsertSyncBooks,
} from "./sync-book-upsert";
import { answerPull } from "./sync-pull";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("sync_books upsert (integration)", () => {
	const userId = `test-upsert-${randomUUID()}`;

	afterAll(async () => {
		await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		await db.delete(socialTakedown).where(eq(socialTakedown.userId, userId));
		await db.delete(syncBookCopy).where(eq(syncBookCopy.userId, userId));
		await db.delete(user).where(eq(user.id, userId));
	});

	function makeBook(overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: "deadbeef",
			title: "Original title",
			author: "Original author",
			fileSize: 10,
			wordCount: 100,
			wordPosition: 0,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000_000,
			...overrides,
		};
	}

	/** Same routing the sync route performs: a payload that claims nothing about
	 *  the reader-editable columns must not be merged as if it cleared them. */
	async function push(book: SyncBook) {
		await db
			.insert(syncBooks)
			.values(bookInsertValues(userId, book))
			.onConflictDoUpdate({ target: bookUpsertTarget, set: bookUpsertSetFor(book) });
	}

	/** A payload from a client build that pre-dates these columns: it omits them
	 *  rather than sending nulls, and sends no position stamp at all. */
	function makeLegacyBook(overrides: Partial<SyncBook> = {}): SyncBook {
		const {
			description: _d,
			language: _l,
			status: _s,
			rating: _r,
			review: _rv,
			tags: _t,
			metadataUpdatedAt: _p,
			...legacy
		} = makeBook(overrides);
		return legacy;
	}

	async function read(bookId: string) {
		const [row] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
		return row;
	}

	test("a newer push applies reader-edited metadata", async () => {
		await push(makeBook());
		await push(
			makeBook({
				title: "Edited title",
				description: "A blurb",
				status: "dropped",
				rating: 5,
				tags: '["scifi"]',
				updatedAt: 2_000_000,
			}),
		);

		const row = await read("deadbeef");
		expect(row.title).toBe("Edited title");
		expect(row.description).toBe("A blurb");
		expect(row.status).toBe("dropped");
		expect(row.rating).toBe(5);
		expect(row.tags).toBe('["scifi"]');
	});

	test("a stale push does not clobber a newer edit", async () => {
		const bookId = "cafebabe";
		await push(makeBook({ bookId, title: "Edited title", rating: 5, updatedAt: 2_000_000 }));
		// Another device, still holding the pre-edit snapshot.
		await push(makeBook({ bookId, title: "Original title", rating: null, updatedAt: 1_000_000 }));

		const row = await read(bookId);
		expect(row.title).toBe("Edited title");
		expect(row.rating).toBe(5);
		// The row keeps the newer revision so the stale device is the one that
		// gets corrected on its next pull.
		expect(row.updatedAt.getTime()).toBe(2_000_000);
	});

	// The rollout case: an app build that pre-dates these columns omits them, and
	// its derived timestamp ties with the value this row was backfilled to.
	test("a same-timestamp push from a client without the columns erases nothing", async () => {
		const bookId = "0badf00d";
		await push(makeBook({ bookId, description: "A blurb", rating: 4, updatedAt: 1_000_000 }));
		await push(makeLegacyBook({ bookId, updatedAt: 1_000_000 }));

		const row = await read(bookId);
		expect(row.description).toBe("A blurb");
		expect(row.rating).toBe(4);
	});

	// The same client one reading session later. Its revision now genuinely
	// exceeds the server's, so every gate in the set clause lets it through:
	// the columns it has never heard of have to be excluded from the merge
	// entirely, not merely gated.
	test("a NEWER push from a client without the columns erases nothing", async () => {
		const bookId = "feedface";
		await push(
			makeBook({
				bookId,
				description: "A blurb",
				status: "dropped",
				rating: 4,
				review: "Not for me",
				tags: '["scifi"]',
				language: "de",
				updatedAt: 1_000_000,
			}),
		);
		await push(makeLegacyBook({ bookId, wordPosition: 42, updatedAt: 5_000_000 }));

		const row = await read(bookId);
		expect(row.description).toBe("A blurb");
		expect(row.status).toBe("dropped");
		expect(row.rating).toBe(4);
		expect(row.review).toBe("Not for me");
		expect(row.tags).toBe('["scifi"]');
		expect(row.language).toBe("de");
		// The reading position it does know about still merges.
		expect(row.wordPosition).toBe(42);
	});

	// word_position deliberately uses `>=` where the metadata columns use `>`:
	// a tie means two devices at the same revision, and the position is the one
	// field where taking the incoming value costs nothing.
	test("a same-timestamp push still applies the reading position", async () => {
		const bookId = "d15ea5e0";
		await push(makeBook({ bookId, wordPosition: 10, updatedAt: 1_000_000 }));
		await push(makeBook({ bookId, wordPosition: 99, updatedAt: 1_000_000 }));

		const row = await read(bookId);
		expect(row.wordPosition).toBe(99);
	});

	// `updated_at` is the position's revision, so a metadata edit leaves it where
	// it was and cannot present a stale position as the newer one. This is what
	// keeps released builds, which read `updated_at` as the position, safe.
	test("a metadata edit does not drag a stale reading position with it", async () => {
		const bookId = "b0a710ff";
		// The device doing the reading.
		await push(makeBook({ bookId, wordPosition: 5000, updatedAt: 2_000_000 }));
		// A second device, behind on reading, rates the book later. Its position
		// revision is still its own older one; only the metadata stamp moves.
		await push(
			makeBook({
				bookId,
				wordPosition: 1000,
				updatedAt: 1_000_000,
				metadataUpdatedAt: 3_000_000,
				rating: 5,
			}),
		);

		const row = await read(bookId);
		expect(row.wordPosition).toBe(5000);
		expect(row.rating).toBe(5);
	});

	test("a push stamped ahead of the server's clock can't outrank a later one", async () => {
		const bookId = "fa57c10c";
		const now = Date.now();
		await push(makeBook({ bookId, wordPosition: 9000, updatedAt: now + 3_600_000 }));
		expect((await read(bookId)).updatedAt.getTime()).toBeLessThanOrEqual(Date.now());

		await new Promise((resolve) => setTimeout(resolve, 5));
		await push(makeBook({ bookId, wordPosition: 5000, updatedAt: Date.now() }));

		expect((await read(bookId)).wordPosition).toBe(5000);
	});

	test("a genuine position advance still wins", async () => {
		const bookId = "0ca55e77";
		await push(makeBook({ bookId, wordPosition: 1000, updatedAt: 1_000_000 }));
		await push(makeBook({ bookId, wordPosition: 7000, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.wordPosition).toBe(7000);
	});

	// A deployed client knows nothing of the metadata columns but has always
	// meant `updated_at` as the position's revision, so its reading still lands.
	test("a client without the metadata columns still syncs its position", async () => {
		const bookId = "1eaced00";
		await push(makeBook({ bookId, wordPosition: 100, updatedAt: 1_000_000 }));
		await push(makeLegacyBook({ bookId, wordPosition: 4200, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.wordPosition).toBe(4200);
	});

	test("the storage place a book came from is kept as first pushed, and only as a pair", async () => {
		const bookId = "5007ce00";
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01" }));
		expect(await read(bookId)).toMatchObject({ sourceConnectorId: null, sourcePath: null });
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" }));
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee02", sourcePath: "other/1.cbz" }));
		await push(makeLegacyBook({ bookId, updatedAt: 3_000_000 }));
		expect(await read(bookId)).toMatchObject({
			sourceConnectorId: "c0ffee01",
			sourcePath: "comics/1.cbz",
		});
	});

	test("a newer place revision re-points the pair, and a null pair with one clears it", async () => {
		const bookId = "5007ce01";
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" }));
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee02",
				sourcePath: "moved/1.cbz",
				placeUpdatedAt: 5_000,
			}),
		);
		expect(await read(bookId)).toMatchObject({
			sourceConnectorId: "c0ffee02",
			sourcePath: "moved/1.cbz",
		});
		expect((await read(bookId)).placeUpdatedAt?.getTime()).toBe(5_000);
		await push(
			makeBook({ bookId, sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 6_000 }),
		);
		expect(await read(bookId)).toMatchObject({ sourceConnectorId: null, sourcePath: null });
		expect((await read(bookId)).placeUpdatedAt?.getTime()).toBe(6_000);
		// Other devices learn of the move-out only through the revision in the pull.
		expect(await pulled(bookId)).toMatchObject({ placeUpdatedAt: 6_000 });
		expect(await pulled(bookId)).not.toHaveProperty("sourceConnectorId");
	});

	async function pulled(bookId: string) {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		const res = await answerPull(userId, new Request("http://test/api/sync"), new Set(), null);
		const body = (await res.json()) as { books: SyncBook[] };
		return body.books.find((b) => b.bookId === bookId);
	}

	test("the pull carries a moved book's pair with its revision", async () => {
		const bookId = "5007ce05";
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee02",
				sourcePath: "moved/5.cbz",
				placeUpdatedAt: 5_000,
			}),
		);
		expect(await pulled(bookId)).toMatchObject({
			sourceConnectorId: "c0ffee02",
			sourcePath: "moved/5.cbz",
			placeUpdatedAt: 5_000,
		});
	});

	test("an older or missing place revision never re-points or clears the pair", async () => {
		const bookId = "5007ce02";
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee02",
				sourcePath: "moved/1.cbz",
				placeUpdatedAt: 5_000,
			}),
		);
		// A device that has not pulled the move yet still holds the old place.
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee01",
				sourcePath: "comics/1.cbz",
				placeUpdatedAt: 4_000,
			}),
		);
		await push(
			makeBook({ bookId, sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 5_000 }),
		);
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" }));
		await push(makeLegacyBook({ bookId, updatedAt: 3_000_000 }));
		expect(await read(bookId)).toMatchObject({
			sourceConnectorId: "c0ffee02",
			sourcePath: "moved/1.cbz",
		});
		expect((await read(bookId)).placeUpdatedAt?.getTime()).toBe(5_000);
	});

	test("lists a pushed place as placed only while the server keeps it (LESE-413.2)", async () => {
		const bookId = "5007ce07";
		const upsert = (book: SyncBook) =>
			db.transaction((tx) => upsertSyncBooks(tx, userId, [book], new Map()));
		const toCloud = makeBook({
			bookId,
			sourceConnectorId: null,
			sourcePath: null,
			placeUpdatedAt: 6_000,
		});
		expect((await upsert(toCloud)).placed).toEqual([bookId]);
		// Another device's older move to c1 loses: its old copies must stay.
		const olderMove = makeBook({
			bookId,
			sourceConnectorId: "c0ffee01",
			sourcePath: "comics/7.cbz",
			placeUpdatedAt: 5_000,
		});
		expect((await upsert(olderMove)).placed).toEqual([]);
		expect((await upsert(makeBook({ bookId, sourceConnectorId: "c0ffee01" }))).placed).toEqual([]);
	});

	test("a pair a move cleared stays cleared against an older or unversioned push", async () => {
		const bookId = "5007ce06";
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" }));
		await push(
			makeBook({ bookId, sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 5_000 }),
		);
		await push(makeBook({ bookId, sourceConnectorId: "c0ffee01", sourcePath: "comics/1.cbz" }));
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee01",
				sourcePath: "comics/1.cbz",
				placeUpdatedAt: 4_000,
			}),
		);
		expect(await read(bookId)).toMatchObject({ sourceConnectorId: null, sourcePath: null });
		expect((await read(bookId)).placeUpdatedAt?.getTime()).toBe(5_000);
	});

	test("a place revision from a clock ahead is clamped to now", async () => {
		const bookId = "5007ce03";
		const before = Date.now();
		await push(
			makeBook({
				bookId,
				sourceConnectorId: "c0ffee01",
				sourcePath: "a.cbz",
				placeUpdatedAt: before + 10 * 86_400_000,
			}),
		);
		expect((await read(bookId)).placeUpdatedAt?.getTime()).toBeLessThanOrEqual(Date.now());
	});

	test("a copy never stores a place, whatever revision it pushes", async () => {
		const bookId = "5007ce04";
		const origin = { originUserId: `test-upsert-owner-${randomUUID()}`, originBookId: "0a0b0c0d" };
		const copy = makeBook({
			bookId,
			sourceConnectorId: "c0ffee01",
			sourcePath: "a.cbz",
			placeUpdatedAt: 5_000,
		});
		await db
			.insert(syncBooks)
			.values(bookInsertValues(userId, copy, origin))
			.onConflictDoUpdate({ target: bookUpsertTarget, set: bookUpsertSetFor(copy) });
		await db
			.insert(syncBooks)
			.values(bookInsertValues(userId, { ...copy, placeUpdatedAt: 9_000 }, origin))
			.onConflictDoUpdate({ target: bookUpsertTarget, set: bookUpsertSetFor(copy) });
		const row = await read(bookId);
		expect(row).toMatchObject({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: null });
	});

	test("the first sitting keeps the earliest value, and a push without it keeps what is stored", async () => {
		const bookId = "f1757000";
		await push(makeBook({ bookId, firstSittingAt: 5_000 }));
		await push(makeBook({ bookId, firstSittingAt: 9_000, updatedAt: 2_000_000 }));
		expect((await read(bookId)).firstSittingAt?.getTime()).toBe(5_000);
		await push(makeLegacyBook({ bookId, wordPosition: 50, updatedAt: 3_000_000 }));
		expect((await read(bookId)).firstSittingAt?.getTime()).toBe(5_000);
		await push(makeBook({ bookId, firstSittingAt: 2_000, updatedAt: 4_000_000 }));
		expect((await read(bookId)).firstSittingAt?.getTime()).toBe(2_000);
	});

	// The add date is a fact about the book, not a revision of it. A device that
	// restored the library stamps itself into `added_at`, and a later push from it
	// must not overwrite the original.
	test("a push without a word count keeps the stored one; a new count replaces it", async () => {
		await push(makeBook({ bookId: "c0c0c0c0", wordCount: 100 }));
		await push(makeBook({ bookId: "c0c0c0c0", wordCount: null, updatedAt: 2_000_000 }));
		expect((await read("c0c0c0c0"))?.wordCount).toBe(100);
		await push(makeBook({ bookId: "c0c0c0c0", wordCount: 120, updatedAt: 3_000_000 }));
		expect((await read("c0c0c0c0"))?.wordCount).toBe(120);
	});

	test("the earliest add date survives a later push", async () => {
		const bookId = "add00001";
		await push(makeBook({ bookId, addedAt: 1_000_000, updatedAt: 1_000_000 }));
		await push(makeBook({ bookId, addedAt: 9_000_000, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.addedAt?.getTime()).toBe(1_000_000);
	});

	test("an earlier add date replaces a later stored one", async () => {
		const bookId = "add00002";
		await push(makeBook({ bookId, addedAt: 9_000_000, updatedAt: 1_000_000 }));
		await push(makeBook({ bookId, addedAt: 1_000_000, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.addedAt?.getTime()).toBe(1_000_000);
	});

	test("a client without the column leaves the stored add date alone", async () => {
		const bookId = "add00003";
		await push(makeBook({ bookId, addedAt: 1_000_000, updatedAt: 1_000_000 }));
		await push(makeLegacyBook({ bookId, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.addedAt?.getTime()).toBe(1_000_000);
	});

	test("the hide-from-profile flag is kept by a push that does not know it", async () => {
		const bookId = "h1de0001";
		await push(
			makeBook({ bookId, hideFromProfile: true, status: "reading", updatedAt: 1_000_000 }),
		);
		// Same device build as today, one reading session later: newer stamp,
		// claims metadata (status), never heard of the flag.
		await push(makeBook({ bookId, status: "reading", rating: 6, updatedAt: 3_000_000 }));
		expect((await read(bookId)).hideFromProfile).toBe(true);
		// A legacy client without any metadata columns.
		await push(makeLegacyBook({ bookId, updatedAt: 4_000_000 }));
		expect((await read(bookId)).hideFromProfile).toBe(true);
	});

	test("the hide-from-profile flag merges on the metadata revision", async () => {
		const bookId = "h1de0002";
		await push(makeBook({ bookId, hideFromProfile: true, updatedAt: 2_000_000 }));
		await push(makeBook({ bookId, hideFromProfile: false, updatedAt: 1_000_000 }));
		expect((await read(bookId)).hideFromProfile).toBe(true);
		await push(makeBook({ bookId, hideFromProfile: false, updatedAt: 3_000_000 }));
		expect((await read(bookId)).hideFromProfile).toBe(false);
	});

	test("a tombstone clears the hide-from-profile flag", async () => {
		const bookId = "h1de0003";
		await push(makeBook({ bookId, hideFromProfile: true, updatedAt: 1_000_000 }));
		await push(makeBook({ bookId, deleted: true, updatedAt: 2_000_000 }));
		expect((await read(bookId)).hideFromProfile).toBe(false);
	});

	const series = (name: string | null, index: number | null, at: number) => ({
		seriesName: name,
		seriesIndex: index,
		seriesUpdatedAt: at,
	});

	test("a push without the series fields leaves a stored series unchanged", async () => {
		const bookId = "5e1e0001";
		await push(makeBook({ bookId, status: "reading", ...series("Foundation", 2, 1_000_000) }));
		// A current build that never heard of the series, with newer metadata.
		await push(makeBook({ bookId, status: "finished", rating: 8, updatedAt: 5_000_000 }));
		// A legacy build without any metadata columns.
		await push(makeLegacyBook({ bookId, updatedAt: 6_000_000 }));
		const row = await read(bookId);
		expect(row.seriesName).toBe("Foundation");
		expect(row.seriesIndex).toBe(2);
		expect(row.seriesUpdatedAt?.getTime()).toBe(1_000_000);
		expect(row.status).toBe("finished");
	});

	test("a series edit and a newer tag edit from another device both survive", async () => {
		const bookId = "5e1e0002";
		await push(makeBook({ bookId, tags: '["a"]', ...series("Foundation", 1, 1_000_000) }));
		// Device A renames the series at t=3.
		await push(
			makeBook({
				bookId,
				tags: '["a"]',
				metadataUpdatedAt: 1_000_000,
				...series("Foundation Trilogy", 2.5, 3_000_000),
			}),
		);
		// Device B, which has not pulled the rename, edits tags at t=4.
		await push(
			makeBook({
				bookId,
				tags: '["a","b"]',
				metadataUpdatedAt: 4_000_000,
				...series("Foundation", 1, 1_000_000),
			}),
		);
		const row = await read(bookId);
		expect(row.tags).toBe('["a","b"]');
		expect(row.seriesName).toBe("Foundation Trilogy");
		expect(row.seriesIndex).toBe(2.5);
		expect(row.seriesUpdatedAt?.getTime()).toBe(3_000_000);
	});

	test("an older series revision never overwrites a newer one; a newer clear does", async () => {
		const bookId = "5e1e0003";
		await push(makeBook({ bookId, ...series("Dune", 1, 2_000_000) }));
		await push(makeBook({ bookId, ...series("Other", 9, 1_000_000) }));
		expect((await read(bookId)).seriesName).toBe("Dune");
		// Same revision: strict `>`, nothing changes.
		await push(makeBook({ bookId, ...series("Other", 9, 2_000_000) }));
		expect((await read(bookId)).seriesName).toBe("Dune");
		await push(makeBook({ bookId, ...series(null, null, 3_000_000) }));
		const row = await read(bookId);
		expect(row.seriesName).toBeNull();
		expect(row.seriesIndex).toBeNull();
	});

	test("a tombstone clears the series", async () => {
		const bookId = "5e1e0004";
		await push(makeBook({ bookId, ...series("Dune", 1, 1_000_000) }));
		await push(
			makeBook({ bookId, deleted: true, updatedAt: 2_000_000, seriesUpdatedAt: 1_000_000 }),
		);
		expect((await read(bookId)).seriesName).toBeNull();
	});

	test("the volume moves with the series revision; a build without it keeps the stored one", async () => {
		const bookId = "5e1e0006";
		await push(makeBook({ bookId, ...series("X-Men", 1, 1_000_000), seriesVolume: "1963" }));
		await push(makeBook({ bookId, ...series("X-Men", 1, 2_000_000) }));
		expect((await read(bookId)).seriesVolume).toBe("1963");
		await push(makeBook({ bookId, ...series("X-Men", 1, 1_500_000), seriesVolume: "2013" }));
		expect((await read(bookId)).seriesVolume).toBe("1963");
		await push(makeBook({ bookId, ...series("X-Men", 1, 3_000_000), seriesVolume: null }));
		expect((await read(bookId)).seriesVolume).toBeNull();
		await push(makeBook({ bookId, ...series("X-Men", 1, 4_000_000), seriesVolume: "2013" }));
		await push(makeBook({ bookId, deleted: true, updatedAt: 5_000_000 }));
		expect((await read(bookId)).seriesVolume).toBeNull();
	});

	test("a series revision ahead of the server's clock is clamped and reported", async () => {
		const bookId = "5e1e0005";
		const now = Date.now();
		const ahead = now + 60 * 60 * 1000;
		const { clamped } = await db.transaction((tx) =>
			upsertSyncBooks(
				tx,
				userId,
				[makeBook({ bookId, updatedAt: now - 1000, ...series("Dune", 1, ahead) })],
				new Map(),
			),
		);
		const stamp = clamped.find((c) => c.bookId === bookId);
		expect(stamp?.seriesUpdatedAt).toBeLessThan(ahead);
		expect((await read(bookId)).seriesUpdatedAt?.getTime()).toBe(stamp?.seriesUpdatedAt);
	});

	// A deleted book keeps none of the reader's own text. Content, cover and
	// chapters were already cleared; private notes must not outlive the delete.
	test("a tombstone clears the reader's notes", async () => {
		const bookId = "dead0000";
		await push(
			makeBook({
				bookId,
				description: "A blurb",
				review: "Private thoughts",
				tags: '["scifi"]',
				rating: 8,
				updatedAt: 1_000_000,
			}),
		);
		await push(makeBook({ bookId, deleted: true, updatedAt: 2_000_000 }));

		const row = await read(bookId);
		expect(row.deleted).toBe(true);
		expect(row.review).toBeNull();
		expect(row.description).toBeNull();
		expect(row.tags).toBeNull();
		expect(row.rating).toBeNull();
	});

	test("a taken-down book is dropped from a push even when its tombstone is gone", async () => {
		await db.insert(socialTakedown).values({ scope: "copy", userId, bookId: "removed" });
		const payload = [makeBook({ bookId: "removed" }), makeBook({ bookId: "allowed" })];
		const refused = await takenDownBookIds(
			db,
			userId,
			payload.map((b) => b.bookId),
		);
		for (const book of payload.filter((b) => !refused.has(b.bookId))) await push(book);
		expect(await read("removed")).toBeUndefined();
		expect(await read("allowed")).toBeDefined();
	});

	test("a pushed book is its own origin, and origin fields in a payload change nothing", async () => {
		const smuggled = {
			...makeBook({ bookId: "0r1g1n01" }),
			originUserId: "someone-else",
			originBookId: "x",
		};
		await push(smuggled as SyncBook);
		expect(await read("0r1g1n01")).toMatchObject({
			originUserId: userId,
			originBookId: "0r1g1n01",
		});
	});

	test("a row with a copy record takes the recorded origin on insert, and later pushes keep it", async () => {
		// The copy record references the user table; the other tests never needed a user row.
		await db.insert(user).values({ id: userId, name: "Upsert", email: `${userId}@example.test` });
		await db.insert(syncBookCopy).values({
			userId,
			bookId: "c0py0001",
			originUserId: "uploader",
			originBookId: "src00001",
			via: "share",
		});
		const [copy] = await db
			.select()
			.from(syncBookCopy)
			.where(and(eq(syncBookCopy.userId, userId), eq(syncBookCopy.bookId, "c0py0001")));
		const book = makeBook({ bookId: "c0py0001" });
		await db
			.insert(syncBooks)
			.values(bookInsertValues(userId, book, copy))
			.onConflictDoUpdate({ target: bookUpsertTarget, set: bookUpsertSetFor(book) });
		expect(await read("c0py0001")).toMatchObject({
			originUserId: "uploader",
			originBookId: "src00001",
		});
		// The next push has no record in hand (values default to own ids) and updates the row: origin unchanged.
		await push(makeBook({ bookId: "c0py0001", wordPosition: 50, updatedAt: 2_000_000 }));
		expect(await read("c0py0001")).toMatchObject({
			originUserId: "uploader",
			originBookId: "src00001",
			wordPosition: 50,
		});
	});
});
