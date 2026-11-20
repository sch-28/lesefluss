// @vitest-environment node
//
// The share and buddy-read accept routes against a real Postgres database.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import { BOOK_REVISIONS_CAPABILITY, SYNC_CAPABILITIES_HEADER } from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	buddyRead,
	buddyReadInvite,
	socialHandle,
	socialNotification,
	socialShare,
	syncBookCopy,
	syncBooks,
} from "~/db/schema";
import { Route as BuddyInviteRespondRoute } from "~/routes/api/social/buddy-read-invite-respond";
import { Route as ShareRespondRoute } from "~/routes/api/social/share-respond";
import { createBuddyRead } from "./buddy-reads";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";
import { createShare } from "./shares";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: {
	request: Request;
	context: { user: { id: string }; session: { id: string } };
}) => Promise<Response>;
const postOf = (route: { options: { server?: unknown } }) =>
	(route.options.server as { handlers: { POST: Handler } }).handlers.POST;

describe.skipIf(!hasDb)("accept routes for a revised book (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-revroute-a-${run}`;
	const bob = `test-revroute-b-${run}`;
	const all = [alice, bob];
	const now = new Date();

	function post(route: { options: { server?: unknown } }, body: object, capabilities?: string) {
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (capabilities !== undefined) headers[SYNC_CAPABILITIES_HEADER] = capabilities;
		return postOf(route)({
			request: new Request("https://lesefluss.test/api/social", {
				method: "POST",
				headers,
				body: JSON.stringify(body),
			}),
			context: { user: { id: bob }, session: { id: "s" } },
		});
	}
	const copiesOf = async (originBookId: string) =>
		db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, bob), eq(syncBooks.originBookId, originBookId)));

	beforeAll(async () => {
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		await claimHandle(alice, `alice_${run}`, "alice");
		await claimHandle(bob, `bob_${run}`, "bob");
		await db.transaction((tx) => createFriendship(tx, alice, bob, now));
		const revised = (bookId: string) => ({
			userId: alice,
			bookId,
			originUserId: alice,
			originBookId: bookId,
			title: "Revised",
			content: "the second text",
			wordCount: 3,
			contentRev: 2,
			textRev: 2,
			updatedAt: now,
		});
		await db.insert(syncBooks).values([revised("cccc1111"), revised("cccc2222")]);
	});

	afterAll(async () => {
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(socialShare).where(inArray(socialShare.senderId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
		await db
			.delete(socialHandle)
			.where(inArray(socialHandle.handle, [`alice_${run}`, `bob_${run}`]));
	});

	test("share-respond refuses a client that sends no capabilities, and copies for one that reads revisions", async () => {
		const { shareId } = await createShare(alice, {
			recipientId: bob,
			bookId: "cccc1111",
			confirmRights: true,
		});

		const refused = await post(ShareRespondRoute, { shareId, action: "accept" });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toMatchObject({ reason: "update_required" });
		expect(await copiesOf("cccc1111")).toEqual([]);

		const accepted = await post(
			ShareRespondRoute,
			{ shareId, action: "accept" },
			BOOK_REVISIONS_CAPABILITY,
		);
		expect(accepted.status).toBe(200);
		expect(await copiesOf("cccc1111")).toMatchObject([{ contentRev: 2, textRev: 2 }]);
	});

	test("buddy-read-invite-respond refuses a client that sends no capabilities, and joins one that reads revisions", async () => {
		const { buddyReadId } = await createBuddyRead(alice, {
			bookId: "cccc2222",
			inviteeIds: [bob],
		});
		const [invite] = await db
			.select()
			.from(buddyReadInvite)
			.where(and(eq(buddyReadInvite.buddyReadId, buddyReadId), eq(buddyReadInvite.inviteeId, bob)));
		const body = { inviteId: invite?.id ?? "", action: "accept" };

		const refused = await post(BuddyInviteRespondRoute, body);
		expect(refused.status).toBe(409);
		expect(await refused.json()).toMatchObject({ reason: "update_required" });
		expect(await copiesOf("cccc2222")).toEqual([]);

		const joined = await post(BuddyInviteRespondRoute, body, BOOK_REVISIONS_CAPABILITY);
		expect(joined.status).toBe(200);
		expect(await copiesOf("cccc2222")).toMatchObject([{ contentRev: 2, textRev: 2 }]);
	});
});
