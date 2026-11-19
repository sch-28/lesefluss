// @vitest-environment node
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const hasDb = Boolean(process.env.DATABASE_URL);
const ID = `gutenberg:test-cover-${randomUUID()}`;
const COVER_URL = "https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg";

let db: typeof import("../../db/index.js").db;
let store: import("../cover-cache.js").CoverStore;

describe.skipIf(!hasDb)("pgCoverStore (integration)", () => {
	beforeAll(async () => {
		const [dbMod, { migrate }, schema, { pgCoverStore }] = await Promise.all([
			import("../../db/index.js"),
			import("../../db/migrate.js"),
			import("../../db/schema.js"),
			import("../cover-store.js"),
		]);
		db = dbMod.db;
		await migrate();
		store = pgCoverStore(db);
		await db.insert(schema.catalogBooks).values({
			id: ID,
			source: "gutenberg",
			title: "Cover cache",
			coverUrl: COVER_URL,
		});
	});

	afterAll(async () => {
		if (db) await db.execute(sql`DELETE FROM catalog_books WHERE id = ${ID}`);
	});

	it("round-trips a cover, replaces it on a second put and counts its bytes", async () => {
		expect(await store.lookup(ID)).toEqual({ coverUrl: COVER_URL, cached: null });
		const before = await store.totalBytes();

		const fetchedAt = new Date("2026-11-19T00:00:00Z");
		await store.put(ID, {
			coverUrl: COVER_URL,
			contentType: "image/jpeg",
			bytes: new Uint8Array([1, 2, 3]),
			fetchedAt,
		});
		await store.put(ID, {
			coverUrl: COVER_URL,
			contentType: "image/png",
			bytes: new Uint8Array([4, 5, 6, 7]),
			fetchedAt,
		});

		const found = await store.lookup(ID);
		expect(found?.cached?.contentType).toBe("image/png");
		expect(new Uint8Array(found?.cached?.bytes ?? [])).toEqual(new Uint8Array([4, 5, 6, 7]));
		expect(found?.cached?.fetchedAt.toISOString()).toBe(fetchedAt.toISOString());
		expect(await store.totalBytes()).toBe(before + 4);
	});

	it("answers null for a book that does not exist", async () => {
		expect(await store.lookup(`gutenberg:missing-${randomUUID()}`)).toBeNull();
	});
});
