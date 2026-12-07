// @vitest-environment node
//
// Who may join another account's pairing, against a real Postgres. Skipped
// without DATABASE_URL; run with `bash scripts/integration-pg.sh`.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialBlock, socialFriendship, socialHandle, socialRestriction } from "~/db/schema";
import { claimHandle } from "~/lib/social/handle";
import { orderedPair } from "~/lib/social/relationship";
import { friendsPairGate } from "./gate";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("pairing gate (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const ids = {
		sharer: `test-pg-s-${run}`,
		friend: `test-pg-f-${run}`,
		stranger: `test-pg-x-${run}`,
		blocked: `test-pg-b-${run}`,
		banned: `test-pg-n-${run}`,
		exiled: `test-pg-m-${run}`,
		shunned: `test-pg-c-${run}`,
		suspended: `test-pg-u-${run}`,
		noHandle: `test-pg-h-${run}`,
	};
	const all = Object.values(ids);

	beforeAll(async () => {
		await db.insert(user).values(
			all.map((id) => ({
				id,
				name: `Name ${id}`,
				email: `${id}@example.test`,
				banned: id === ids.banned || id === ids.exiled,
			})),
		);
		for (const [key, id] of Object.entries(ids)) {
			if (id !== ids.noHandle) await claimHandle(id, `${key.toLowerCase()}_${run}`, `Name ${key}`);
		}
		// Friendships written directly: a ban or a block would refuse making them.
		const friendships = [
			[ids.sharer, ids.friend],
			[ids.sharer, ids.blocked],
			[ids.sharer, ids.banned],
			[ids.sharer, ids.noHandle],
			[ids.suspended, ids.friend],
			[ids.exiled, ids.friend],
			[ids.sharer, ids.shunned],
		] as const;
		await db.insert(socialFriendship).values(
			friendships.map(([a, b]) => {
				const [userLow, userHigh] = orderedPair(a, b);
				return { userLow, userHigh };
			}),
		);
		await db.insert(socialBlock).values([
			{ blockerId: ids.blocked, blockedId: ids.sharer },
			{ blockerId: ids.sharer, blockedId: ids.shunned },
		]);
		await db.insert(socialRestriction).values({
			userId: ids.suspended,
			kind: "sharing_suspended",
			reason: "test",
			createdBy: "test",
		});
	});

	afterAll(async () => {
		await db.delete(socialRestriction).where(inArray(socialRestriction.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	test("admits a friend and names both accounts as the server knows them", async () => {
		expect(await friendsPairGate(ids.sharer, ids.friend)).toEqual({
			initiator: expect.objectContaining({ userId: ids.sharer, handle: `sharer_${run}` }),
			joiner: expect.objectContaining({ userId: ids.friend, handle: `friend_${run}` }),
		});
	});

	test.each([
		["a stranger", () => [ids.sharer, ids.stranger]],
		["a friend who blocked the sharer", () => [ids.sharer, ids.blocked]],
		["a friend the sharer blocked", () => [ids.sharer, ids.shunned]],
		["a banned friend", () => [ids.sharer, ids.banned]],
		["a friend of a banned sharer", () => [ids.exiled, ids.friend]],
		["a friend without a handle", () => [ids.sharer, ids.noHandle]],
		["the sharer itself", () => [ids.sharer, ids.sharer]],
		["anyone, when the sharer may not share", () => [ids.suspended, ids.friend]],
		["an account that does not exist", () => [ids.sharer, `nobody-${run}`]],
	])("refuses %s", async (_who, pair) => {
		const [initiator, joiner] = pair() as [string, string];
		expect(await friendsPairGate(initiator, joiner)).toBeNull();
	});
});
