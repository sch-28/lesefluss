// @vitest-environment node
//
// LESE-379: storageCopyPlaces resolves every owner's sharing state in a fixed
// number of queries, however many owners the viewer's copies come from.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import * as schema from "~/db/schema";
import {
	buddyRead,
	buddyReadMember,
	socialBlock,
	socialRestriction,
	syncBooks,
	syncConnectors,
} from "~/db/schema";
import { storageCopyPlaces } from "./page-book-copy";

const hasDb = Boolean(process.env.DATABASE_URL);
const DAY_MS = 86_400_000;
const CONNECTOR = "c0ffee01";
const MANY = 40;

describe.skipIf(!hasDb)("storageCopyPlaces owner checks (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const uid = (name: string) => `test-scp-${name}-${run}`;
	const now = new Date();
	const viewer = uid("viewer");
	const fewViewer = uid("few");
	const sharing = [uid("ok1"), uid("ok2")];
	const suspended = uid("suspended");
	const liftedSuspension = uid("lifted");
	const banned = uid("banned");
	const banExpired = uid("banexp");
	const deleted = uid("deleted");
	const blockedByViewer = uid("blockedby");
	const blockingViewer = uid("blocking");
	const many = Array.from({ length: MANY }, (_, i) => uid(`m${i}`));
	const owners = [
		...sharing,
		suspended,
		liftedSuspension,
		banned,
		banExpired,
		deleted,
		blockedByViewer,
		blockingViewer,
		...many,
	];
	const users = [viewer, fewViewer, ...owners.filter((o) => o !== deleted)];
	const allIds = [viewer, fewViewer, ...owners];
	let counter = 0;
	const sha = (owner: string) => owner.padEnd(64, "0").slice(0, 64);

	let queries = 0;
	const pool = new Pool({ connectionString: process.env.DATABASE_URL });
	const counted = drizzle(pool, { schema, logger: { logQuery: () => void queries++ } });

	function pageRow(
		userId: string,
		bookId: string,
		originUserId: string,
		originBookId: string,
		extra: Partial<typeof syncBooks.$inferInsert> = {},
	): typeof syncBooks.$inferInsert {
		return {
			userId,
			bookId,
			originUserId,
			originBookId,
			title: "Comic",
			content: null,
			wordCount: 100,
			wordPosition: 0,
			positionUnit: "page",
			sourceSha256: sha(originUserId),
			originalFormat: "cbz",
			updatedAt: new Date(now.getTime() - DAY_MS),
			...extra,
		};
	}

	/** Gives `viewerId` one copy of each owner's storage book; returns the copy id per owner. */
	async function copiesFrom(viewerId: string, from: string[]): Promise<Map<string, string>> {
		const ids = new Map(from.map((o) => [o, (counter++).toString(16).padStart(8, "0")]));
		await db
			.insert(syncBooks)
			.values(from.map((o) => pageRow(viewerId, ids.get(o) as string, o, "ab000001")));
		return ids;
	}

	let copyOf = new Map<string, string>();

	beforeAll(async () => {
		await db
			.insert(user)
			.values(users.map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })));
		await db
			.update(user)
			.set({ banned: true })
			.where(inArray(user.id, [banned]));
		await db
			.update(user)
			.set({ banned: true, banExpires: new Date(now.getTime() - DAY_MS) })
			.where(inArray(user.id, [banExpired]));
		await db.insert(syncBooks).values(
			owners.map((o) =>
				pageRow(o, "ab000001", o, "ab000001", {
					sourceConnectorId: CONNECTOR,
					sourcePath: "comics/one.cbz",
				}),
			),
		);
		await db.insert(syncConnectors).values(
			users
				.filter((u) => u !== viewer && u !== fewViewer)
				.map((u) => ({
					userId: u,
					connectorId: CONNECTOR,
					kind: "s3" as const,
					label: `Shelf ${u}`,
					displayHost: "s3.example.test",
					createdAt: now,
					updatedAt: now,
				})),
		);
		await db.insert(socialRestriction).values([
			{
				userId: suspended,
				kind: "sharing_suspended",
				until: new Date(now.getTime() + DAY_MS),
				reason: "test",
				createdBy: "test",
			},
			{
				userId: liftedSuspension,
				kind: "sharing_suspended",
				until: null,
				reason: "test",
				createdBy: "test",
				liftedAt: new Date(now.getTime() - DAY_MS),
				liftedBy: "test",
			},
		]);
		await db.insert(socialBlock).values([
			{ blockerId: viewer, blockedId: blockedByViewer },
			{ blockerId: blockingViewer, blockedId: viewer },
			// Blocks between others must not hide anything from the viewer.
			{ blockerId: sharing[1], blockedId: many[0] },
		]);
		copyOf = await copiesFrom(viewer, owners);
		await copiesFrom(fewViewer, sharing);
		const [read] = await db
			.insert(buddyRead)
			.values({ originUserId: sharing[0], originBookId: "ab000001", title: "Comic" })
			.returning({ id: buddyRead.id });
		await db.insert(buddyReadMember).values({
			buddyReadId: read.id,
			userId: viewer,
			bookId: copyOf.get(sharing[0]) as string,
		});
	});

	afterAll(async () => {
		await pool.end();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, allIds));
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, allIds));
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, allIds));
		await db.delete(syncConnectors).where(inArray(syncConnectors.userId, allIds));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, allIds));
		await db.delete(user).where(inArray(user.id, users));
	});

	test("withholds the places of suspended, banned, deleted and blocked-either-way owners", async () => {
		const places = await storageCopyPlaces(db, viewer, now);
		const placed = [...places.keys()].sort();
		const expected = [...sharing, liftedSuspension, banExpired, ...many]
			.map((o) => copyOf.get(o) as string)
			.sort();
		expect(placed).toEqual(expected);
		expect(places.get(copyOf.get(sharing[0]) as string)).toEqual({
			sourceConnectorId: CONNECTOR,
			sourcePath: "comics/one.cbz",
			sourceConnectorLabel: `Shelf ${sharing[0]}`,
			sourceOwnerId: sharing[0],
		});
		expect(places.get(copyOf.get(sharing[1]) as string)).toEqual({ sourcePlaceWithheld: true });
	});

	test("runs the same few queries for two owners as for fifty", async () => {
		queries = 0;
		const few = await storageCopyPlaces(counted, fewViewer, now);
		const fewQueries = queries;
		queries = 0;
		await storageCopyPlaces(counted, viewer, now);
		expect(few.size).toBe(2);
		expect(owners.length).toBeGreaterThan(MANY);
		expect(queries).toBe(fewQueries);
		expect(queries).toBeLessThanOrEqual(4);
	});
});
