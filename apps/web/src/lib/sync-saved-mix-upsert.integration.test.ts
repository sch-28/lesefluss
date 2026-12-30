// @vitest-environment node
//
// Saved mix upsert against a real Postgres database. Skipped when
// DATABASE_URL is unset so it never breaks `pnpm test`.
import { randomUUID } from "node:crypto";
import { SAVED_MIX_LIMIT, type SyncSavedMix } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { db } from "~/db";
import { syncSavedMixes } from "~/db/schema";
import { upsertSyncSavedMixes } from "./sync-saved-mix-upsert";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("sync_saved_mixes upsert (integration)", () => {
	const userId = `test-saved-mix-upsert-${randomUUID()}`;
	const MIX_ID: string = randomUUID();

	afterEach(async () => {
		await db.delete(syncSavedMixes).where(eq(syncSavedMixes.userId, userId));
	});

	const makeMix = (overrides: Partial<SyncSavedMix> = {}): SyncSavedMix => ({
		mixId: MIX_ID,
		name: "Rainy night",
		mix: '{"master":0.4,"layers":{"rain":0.6,"whales":0.2}}',
		deleted: false,
		createdAt: 1_000_000,
		updatedAt: 1_000_000,
		...overrides,
	});

	async function read(id = MIX_ID) {
		const [row] = await db
			.select()
			.from(syncSavedMixes)
			.where(and(eq(syncSavedMixes.userId, userId), eq(syncSavedMixes.mixId, id)));
		return row;
	}

	test("a newer edit wins and an older one is ignored", async () => {
		await upsertSyncSavedMixes(db, userId, [makeMix()]);
		await upsertSyncSavedMixes(db, userId, [makeMix({ name: "Storm", updatedAt: 2_000_000 })]);
		await upsertSyncSavedMixes(db, userId, [makeMix({ name: "Old", updatedAt: 1_500_000 })]);
		expect(await read()).toMatchObject({ name: "Storm", mix: makeMix().mix, deleted: false });
	});

	test("an old live copy does not lift a delete; its Undo with a newer stamp does", async () => {
		await upsertSyncSavedMixes(db, userId, [makeMix()]);
		await upsertSyncSavedMixes(db, userId, [makeMix({ deleted: true, updatedAt: 2_000_000 })]);
		await upsertSyncSavedMixes(db, userId, [makeMix()]);
		expect((await read())?.deleted).toBe(true);
		await upsertSyncSavedMixes(db, userId, [makeMix({ updatedAt: 3_000_000 })]);
		expect((await read())?.deleted).toBe(false);
	});

	test("a tombstone of a mix the server never had is not stored", async () => {
		await upsertSyncSavedMixes(db, userId, [makeMix({ deleted: true })]);
		expect(await read()).toBeUndefined();
	});

	test(`keeps at most ${SAVED_MIX_LIMIT} live mixes per account, tombstones aside`, async () => {
		const live = Array.from({ length: SAVED_MIX_LIMIT }, () => makeMix({ mixId: randomUUID() }));
		await upsertSyncSavedMixes(db, userId, live);
		const extra = makeMix({ mixId: randomUUID() });
		await upsertSyncSavedMixes(db, userId, [extra]);
		expect(await read(extra.mixId)).toBeUndefined();

		const first = live[0];
		if (!first) throw new Error("no mix");
		await upsertSyncSavedMixes(db, userId, [
			{ ...first, deleted: true, updatedAt: 2_000_000 },
			extra,
		]);
		expect((await read(extra.mixId))?.deleted).toBe(false);
	});
});
