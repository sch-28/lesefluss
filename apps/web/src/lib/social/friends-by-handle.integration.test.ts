// @vitest-environment node
//
// Friend requests by handle against a real Postgres database. Skipped when
// DATABASE_URL is unset; run with `bash scripts/integration-pg.sh`.
import { randomUUID } from "node:crypto";
import { MAX_PENDING_OUTGOING_REQUESTS } from "@lesefluss/core";
import { and, eq, inArray, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialFriendRequest, socialHandle, socialProfile } from "~/db/schema";
import { Route as ByIdRoute } from "~/routes/api/social/friend-request";
import { Route as ByHandleRoute } from "~/routes/api/social/friend-request-by-handle";
import { sharesActiveBuddyRead } from "./buddy-read-eligibility";
import { SocialError } from "./errors";
import {
	blockUser,
	cancelRequest,
	listRelationships,
	respondToRequest,
	sendFriendRequest,
	sendFriendRequestByHandle,
} from "./friends";
import { claimHandle } from "./handle";

// No shared buddy read anywhere: knowing the handle is what lets a request through.
vi.mock("./buddy-read-eligibility", () => ({ sharesActiveBuddyRead: vi.fn(async () => false) }));
const eligibility = vi.mocked(sharesActiveBuddyRead);

vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: {
	request: Request;
	context: { user: { id: string }; session: { id: string } };
}) => Promise<Response>;

function post(route: { options: { server?: unknown } }, userId: string, body: object) {
	const handler = (route.options.server as { handlers: { POST: Handler } }).handlers.POST;
	return handler({
		request: new Request("https://lesefluss.test/api/social", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		context: { user: { id: userId }, session: { id: "s" } },
	});
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (err) {
		if (err instanceof SocialError) return err.code;
		throw err;
	}
	throw new Error("expected a SocialError");
}

describe.skipIf(!hasDb)("friend request by handle (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const ids = {
		ann: `test-fh-a-${run}`,
		ben: `test-fh-b-${run}`,
		cat: `test-fh-c-${run}`,
		dan: `test-fh-d-${run}`,
		eve: `test-fh-e-${run}`,
		ban: `test-fh-x-${run}`,
		fay: `test-fh-f-${run}`,
		gil: `test-fh-g-${run}`,
		none: `test-fh-n-${run}`,
	};
	const all = Object.values(ids);
	const handle = (key: string) => `${key}_${run}`;

	beforeAll(async () => {
		await db.insert(user).values(
			all.map((id) => ({
				id,
				name: `Name ${id}`,
				email: `${id}@example.test`,
				banned: id === ids.ban,
			})),
		);
		for (const [key, id] of Object.entries(ids)) {
			if (key === "none") continue;
			await claimHandle(id, handle(key), `Name ${key}`);
		}
		// Fay's request is the encounter blockUser needs; Gil then blocks her.
		await sendFriendRequestByHandle(ids.fay, handle("gil"));
		await blockUser(ids.gil, ids.fay);
	});

	afterAll(async () => {
		await db.delete(user).where(inArray(user.id, all));
		const rows = await db.select({ handle: socialHandle.handle }).from(socialHandle);
		const mine = rows.map((r) => r.handle).filter((h) => h.endsWith(`_${run}`));
		if (mine.length > 0) await db.delete(socialHandle).where(inArray(socialHandle.handle, mine));
	});

	async function requestsBetween(a: string, b: string) {
		return db
			.select()
			.from(socialFriendRequest)
			.where(
				or(
					and(eq(socialFriendRequest.requesterId, a), eq(socialFriendRequest.addresseeId, b)),
					and(eq(socialFriendRequest.requesterId, b), eq(socialFriendRequest.addresseeId, a)),
				),
			);
	}

	test("an exact handle sends a request that shows as pending, without a shared buddy read", async () => {
		const result = await sendFriendRequestByHandle(ids.ann, handle("ben"));
		// Only the handle comes back: a send must not turn a handle into an account id, name or avatar.
		expect(result).toEqual({ outcome: "sent", handle: handle("ben") });
		const ann = await listRelationships(ids.ann);
		expect(ann.outgoing.map((r) => r.userId)).toEqual([ids.ben]);
		const ben = await listRelationships(ids.ben);
		expect(ben.incoming.map((r) => r.userId)).toEqual([ids.ann]);
		// The userId route keeps its buddy-read gate.
		await expect(sendFriendRequest(ids.ann, ids.cat)).rejects.toMatchObject({ code: "not_found" });
		expect(eligibility).toHaveBeenCalled();
	});

	test("a leading @ and other letter case reach the same user", async () => {
		const result = await sendFriendRequestByHandle(ids.cat, `  @${handle("BEN").toUpperCase()} `);
		expect(result).toEqual({ outcome: "sent", handle: handle("ben") });
		expect(await requestsBetween(ids.cat, ids.ben)).toHaveLength(1);
	});

	test("a released handle no longer reaches its last owner", async () => {
		await db
			.insert(socialHandle)
			.values({ handle: handle("gone"), userId: ids.cat, releasedAt: new Date() });
		expect(await rejectionCode(sendFriendRequestByHandle(ids.ann, handle("gone")))).toBe(
			"not_found",
		);
		expect(await requestsBetween(ids.ann, ids.cat)).toHaveLength(0);
	});

	test("only an active handle claim counts, not a profile's stale copy of one", async () => {
		await db
			.update(socialProfile)
			.set({ handle: handle("stale") })
			.where(eq(socialProfile.userId, ids.cat));
		try {
			expect(await rejectionCode(sendFriendRequestByHandle(ids.ann, handle("stale")))).toBe(
				"not_found",
			);
			expect(await requestsBetween(ids.ann, ids.cat)).toHaveLength(0);
		} finally {
			await db
				.update(socialProfile)
				.set({ handle: handle("cat") })
				.where(eq(socialProfile.userId, ids.cat));
		}
	});

	test("unknown, malformed, blocked and banned handles all answer the same not_found", async () => {
		const attempts: [string, string][] = [
			[ids.dan, `nobody_${run}`],
			[ids.dan, "a b!"],
			[ids.dan, ""],
			[ids.fay, handle("gil")],
			[ids.gil, handle("fay")],
			[ids.dan, handle("ban")],
		];
		const codes: string[] = [];
		for (const [me, typed] of attempts) {
			codes.push(await rejectionCode(sendFriendRequestByHandle(me, typed)));
		}
		expect(codes).toEqual(Array(codes.length).fill("not_found"));
		expect(await requestsBetween(ids.dan, ids.ban)).toHaveLength(0);
		expect(await requestsBetween(ids.fay, ids.gil)).toHaveLength(0);
	});

	test("own handle, an existing friend and a pending request each say so and send nothing new", async () => {
		expect(await sendFriendRequestByHandle(ids.dan, handle("DAN"))).toEqual({
			outcome: "own_handle",
		});
		expect(await requestsBetween(ids.dan, ids.dan)).toHaveLength(0);

		expect((await sendFriendRequestByHandle(ids.dan, handle("eve"))).outcome).toBe("sent");
		expect((await sendFriendRequestByHandle(ids.dan, handle("eve"))).outcome).toBe(
			"already_pending",
		);
		expect(await requestsBetween(ids.dan, ids.eve)).toHaveLength(1);

		// Eve asking back accepts Dan's request.
		const back = await sendFriendRequestByHandle(ids.eve, handle("dan"));
		expect(back).toEqual({ outcome: "now_friends", handle: handle("dan") });
		expect((await sendFriendRequestByHandle(ids.dan, handle("eve"))).outcome).toBe(
			"already_friends",
		);
		expect(await requestsBetween(ids.dan, ids.eve)).toHaveLength(0);
	});

	test("a declined request still reads as pending to the sender and does not reach them again", async () => {
		await sendFriendRequestByHandle(ids.cat, handle("eve"));
		const [request] = await requestsBetween(ids.cat, ids.eve);
		if (!request) throw new Error("expected a request");
		await respondToRequest(ids.eve, request.id, "decline");
		expect((await sendFriendRequestByHandle(ids.cat, handle("eve"))).outcome).toBe(
			"already_pending",
		);
		expect((await listRelationships(ids.eve)).incoming).toHaveLength(0);
	});

	test("cancelling a declined request keeps its cooldown: a new add reads as sent but does not reach them", async () => {
		const [declined] = await requestsBetween(ids.cat, ids.eve);
		if (declined?.state !== "declined") throw new Error("expected the declined request");
		await cancelRequest(ids.cat, declined.id);
		const toEve = async () =>
			(await listRelationships(ids.cat)).outgoing.filter((p) => p.userId === ids.eve);
		expect(await toEve()).toHaveLength(0);

		// Reads exactly like a re-add after cancelling a request still waiting.
		expect((await sendFriendRequestByHandle(ids.cat, handle("eve"))).outcome).toBe("sent");
		const [listed] = await toEve();
		expect(listed?.requestId).not.toBe(declined.id);
		expect((await listRelationships(ids.eve)).incoming).toHaveLength(0);
		expect(await requestsBetween(ids.cat, ids.eve)).toMatchObject([
			{ id: listed?.requestId, state: "declined", resolvedAt: declined.resolvedAt },
		]);
	});

	test("a sender without a handle is sent to the handle claim", async () => {
		expect(await rejectionCode(sendFriendRequestByHandle(ids.none, handle("ann")))).toBe(
			"handle_required",
		);
	});

	test("by-handle and by-id requests share one rate limit and answer rate_limited past it", async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 15; i++) {
			statuses.push((await post(ByHandleRoute, ids.dan, { handle: `nobody${i}_${run}` })).status);
			statuses.push((await post(ByIdRoute, ids.dan, { userId: `nobody-${i}` })).status);
		}
		expect(statuses).toEqual(Array(30).fill(404));
		const limited = await post(ByHandleRoute, ids.dan, { handle: handle("ann") });
		expect(limited.status).toBe(429);
		expect(await limited.json()).toMatchObject({ reason: "rate_limited" });
		expect((await post(ByIdRoute, ids.dan, { userId: ids.ann })).status).toBe(429);
	});

	test("at the pending-request cap, a taken handle and an unknown one answer the same (LESE-420)", async () => {
		const sender = `test-fh-cap-${run}`;
		const others = Array.from(
			{ length: MAX_PENDING_OUTGOING_REQUESTS },
			(_, i) => `${sender}-${i}`,
		);
		await db
			.insert(user)
			.values(
				[sender, ...others].map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })),
			);
		try {
			await claimHandle(sender, handle("cap"), "Name cap");
			await db.insert(socialFriendRequest).values(
				others.map((addresseeId) => ({
					requesterId: sender,
					addresseeId,
					state: "pending" as const,
					createdAt: new Date(),
				})),
			);
			expect(await rejectionCode(sendFriendRequestByHandle(sender, handle("ann")))).toBe(
				"limit_reached",
			);
			expect(await rejectionCode(sendFriendRequestByHandle(sender, `nobody_${run}`))).toBe(
				"limit_reached",
			);
			expect(await requestsBetween(sender, ids.ann)).toEqual([]);
		} finally {
			await db.delete(user).where(inArray(user.id, [sender, ...others]));
		}
	});

	test("the route answers an unknown handle and a blocked one with the same body", async () => {
		const unknown = await post(ByHandleRoute, ids.cat, { handle: `nobody_${run}` });
		const blocked = await post(ByHandleRoute, ids.fay, { handle: handle("gil") });
		expect(unknown.status).toBe(404);
		expect(blocked.status).toBe(404);
		expect(await blocked.json()).toEqual(await unknown.json());
	});
});
