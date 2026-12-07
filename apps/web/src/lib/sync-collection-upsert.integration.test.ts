// @vitest-environment node
//
// Collection merge rules against a real Postgres database. Skipped when
// DATABASE_URL is unset so it never breaks `pnpm test`.
import { randomUUID } from "node:crypto";
import type { SyncCollection, SyncCollectionBook } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db } from "~/db";
import { syncCollectionBooks, syncCollections } from "~/db/schema";
import { upsertSyncCollectionBooks, upsertSyncCollections } from "./sync-collection-upsert";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("sync collections upsert (integration)", () => {
	const userId = `test-collection-upsert-${randomUUID()}`;

	afterAll(async () => {
		await db.delete(syncCollections).where(eq(syncCollections.userId, userId));
		await db.delete(syncCollectionBooks).where(eq(syncCollectionBooks.userId, userId));
	});

	function collection(overrides: Partial<SyncCollection> = {}): SyncCollection {
		return {
			collectionId: "c1",
			name: "Favourites",
			sortOrder: 1,
			deleted: false,
			createdAt: 1_000_000,
			updatedAt: 1_000_000,
			...overrides,
		};
	}

	function member(bookId: string, overrides: Partial<SyncCollectionBook> = {}): SyncCollectionBook {
		return { collectionId: "c1", bookId, deleted: false, updatedAt: 1_000_000, ...overrides };
	}

	async function members(collectionId: string) {
		const rows = await db
			.select()
			.from(syncCollectionBooks)
			.where(
				and(
					eq(syncCollectionBooks.userId, userId),
					eq(syncCollectionBooks.collectionId, collectionId),
				),
			);
		return Object.fromEntries(rows.map((r) => [r.bookId, r.deleted]));
	}

	async function readCollection(collectionId: string) {
		const [row] = await db
			.select()
			.from(syncCollections)
			.where(
				and(eq(syncCollections.userId, userId), eq(syncCollections.collectionId, collectionId)),
			);
		return row;
	}

	test("two devices adding different books to one collection keep both", async () => {
		await upsertSyncCollectionBooks(db, userId, [member("aaaaaaaa")]);
		await upsertSyncCollectionBooks(db, userId, [member("bbbbbbbb")]);
		expect(await members("c1")).toEqual({ aaaaaaaa: false, bbbbbbbb: false });
	});

	test("a re-add after a remove wins by updatedAt, and an older remove cannot undo it", async () => {
		await upsertSyncCollectionBooks(db, userId, [
			member("cccccccc", { collectionId: "c2", updatedAt: 1_000 }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("cccccccc", { collectionId: "c2", deleted: true, updatedAt: 2_000 }),
		]);
		expect(await members("c2")).toEqual({ cccccccc: true });
		await upsertSyncCollectionBooks(db, userId, [
			member("cccccccc", { collectionId: "c2", updatedAt: 3_000 }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("cccccccc", { collectionId: "c2", deleted: true, updatedAt: 2_000 }),
		]);
		expect(await members("c2")).toEqual({ cccccccc: false });
	});

	test("a newer rename wins and an older one is ignored", async () => {
		await upsertSyncCollections(db, userId, [collection({ collectionId: "c3" })]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c3", name: "Later", updatedAt: 3_000_000 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c3", name: "Earlier", updatedAt: 2_000_000 }),
		]);
		expect((await readCollection("c3"))?.name).toBe("Later");
	});

	test("a collection or membership missing from a push is left alone", async () => {
		await upsertSyncCollections(db, userId, [collection({ collectionId: "c4" })]);
		await upsertSyncCollections(db, userId, [collection({ collectionId: "c5" })]);
		await upsertSyncCollectionBooks(db, userId, []);
		expect((await readCollection("c4"))?.deleted).toBe(false);
		expect(await members("c1")).toEqual({ aaaaaaaa: false, bbbbbbbb: false });
	});

	test("a push repeating one membership keeps the newest copy", async () => {
		await upsertSyncCollectionBooks(db, userId, [
			member("dddddddd", { collectionId: "c6", updatedAt: 5_000 }),
			member("dddddddd", { collectionId: "c6", deleted: true, updatedAt: 6_000 }),
		]);
		expect(await members("c6")).toEqual({ dddddddd: true });
	});

	test("a push from a client that omits the series fields keeps the stored ones", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c7", ordered: true, seriesKey: "the expanse" }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("eeeeeeee", { collectionId: "c7", seriesIndex: 2, position: 1.5 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c7", name: "Renamed", updatedAt: 2_000_000 }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("eeeeeeee", { collectionId: "c7", updatedAt: 2_000_000 }),
		]);
		const stored = await readCollection("c7");
		expect(stored).toMatchObject({ name: "Renamed", ordered: true, seriesKey: "the expanse" });
		const [membership] = await db
			.select()
			.from(syncCollectionBooks)
			.where(
				and(eq(syncCollectionBooks.userId, userId), eq(syncCollectionBooks.collectionId, "c7")),
			);
		expect(membership).toMatchObject({ seriesIndex: 2, position: 1.5 });
	});

	test("a newer push that carries the series fields clears them with null", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c8", ordered: true, seriesKey: "dune" }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("ffffffff", { collectionId: "c8", seriesIndex: 1, position: 3 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c8", ordered: false, seriesKey: null, updatedAt: 2_000_000 }),
		]);
		await upsertSyncCollectionBooks(db, userId, [
			member("ffffffff", {
				collectionId: "c8",
				seriesIndex: null,
				position: null,
				updatedAt: 2_000_000,
			}),
		]);
		expect(await readCollection("c8")).toMatchObject({ ordered: false, seriesKey: null });
		const [membership] = await db
			.select()
			.from(syncCollectionBooks)
			.where(
				and(eq(syncCollectionBooks.userId, userId), eq(syncCollectionBooks.collectionId, "c8")),
			);
		expect(membership).toMatchObject({ seriesIndex: null, position: null });
	});

	test("a new row from an old client takes the defaults", async () => {
		await upsertSyncCollections(db, userId, [collection({ collectionId: "c9" })]);
		expect(await readCollection("c9")).toMatchObject({ ordered: false, seriesKey: null });
	});

	test("a shelf view survives a push from a client without views, and a newer null clears it", async () => {
		const view = '{"v":1,"groupBy":"author"}';
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c10", view, updatedAt: 1_000 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c10", name: "Renamed", updatedAt: 2_000 }),
		]);
		expect(await readCollection("c10")).toMatchObject({ name: "Renamed", view });
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c10", view: null, updatedAt: 3_000 }),
		]);
		expect(await readCollection("c10")).toMatchObject({ view: null });
	});

	test("a card display and description survive a push from a client without them, and a newer null clears them", async () => {
		await upsertSyncCollections(db, userId, [
			collection({
				collectionId: "c11",
				display: "card",
				description: "In order.",
				updatedAt: 1_000,
			}),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c11", name: "Renamed", updatedAt: 2_000 }),
		]);
		expect(await readCollection("c11")).toMatchObject({
			name: "Renamed",
			display: "card",
			description: "In order.",
		});
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c11", display: null, description: null, updatedAt: 3_000 }),
		]);
		expect(await readCollection("c11")).toMatchObject({ display: null, description: null });
	});

	const PICTURE = `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n")}`;

	test("a picture survives a push from a client without pictures, and a newer null clears it", async () => {
		await upsertSyncCollections(db, userId, [
			collection({
				collectionId: "c12",
				coverImage: PICTURE,
				coverBookId: "0123abcd",
				updatedAt: 1_000,
			}),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c12", name: "Renamed", updatedAt: 2_000 }),
		]);
		expect(await readCollection("c12")).toMatchObject({
			coverImage: PICTURE,
			coverBookId: "0123abcd",
		});
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c12", coverImage: null, coverBookId: null, updatedAt: 3_000 }),
		]);
		expect(await readCollection("c12")).toMatchObject({ coverImage: null, coverBookId: null });
	});

	test("a deleted collection keeps no picture, also when the delete comes from an old client", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c13", coverImage: PICTURE, updatedAt: 1_000 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c13", deleted: true, updatedAt: 2_000 }),
		]);
		expect(await readCollection("c13")).toMatchObject({ deleted: true, coverImage: null });
	});

	test("a picture over the room left is not stored and the stored one stays", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c14", coverImage: PICTURE, updatedAt: 1_000 }),
		]);
		const other = `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\nother")}`;
		const refused = await upsertSyncCollections(
			db,
			userId,
			[collection({ collectionId: "c14", coverImage: other, updatedAt: 2_000 })],
			4,
		);
		expect(refused).toEqual(["c14"]);
		expect(await readCollection("c14")).toMatchObject({ coverImage: PICTURE });
	});

	test("a full account still takes the picture it already stores", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c15", coverImage: PICTURE, updatedAt: 1_000 }),
		]);
		const refused = await upsertSyncCollections(
			db,
			userId,
			[collection({ collectionId: "c15", coverImage: PICTURE, updatedAt: 2_000 })],
			0,
		);
		expect(refused).toEqual([]);
		expect(await readCollection("c15")).toMatchObject({ coverImage: PICTURE });
	});

	test("a folder is stored as a pair or not at all, watched only with one, and kept when omitted", async () => {
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c16", sourceConnectorId: "c0ffee01", watched: true }),
		]);
		expect(await readCollection("c16")).toMatchObject({
			sourceConnectorId: null,
			sourcePath: null,
			watched: false,
		});
		const folder = { sourceConnectorId: "c0ffee01", sourcePath: "comics/part-7/", watched: true };
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c16", ...folder, updatedAt: 2_000_000 }),
		]);
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c16", name: "Renamed", updatedAt: 3_000_000 }),
		]);
		expect(await readCollection("c16")).toMatchObject({ ...folder, name: "Renamed" });
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c16", ...folder, watched: false, updatedAt: 4_000_000 }),
		]);
		expect(await readCollection("c16")).toMatchObject({ ...folder, watched: false });
		await upsertSyncCollections(db, userId, [
			collection({ collectionId: "c16", sourcePath: "comics/other/", updatedAt: 5_000_000 }),
		]);
		expect(await readCollection("c16")).toMatchObject({
			sourceConnectorId: null,
			sourcePath: null,
		});
	});
});
