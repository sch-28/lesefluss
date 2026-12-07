// @vitest-environment node
//
// What a Google or Discord sign-in does to an email that already has an
// account, run through better-auth's own OAuth user handling against a real
// Postgres database. Skipped when DATABASE_URL is unset.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const hasDb = Boolean(process.env.DATABASE_URL);

// `~/lib/auth` reads these at import time; none of them is exercised here.
process.env.BETTER_AUTH_SECRET ??= "test-secret";
process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
process.env.GOOGLE_CLIENT_ID ??= "test";
process.env.GOOGLE_CLIENT_SECRET ??= "test";
process.env.DISCORD_CLIENT_ID ??= "test";
process.env.DISCORD_CLIENT_SECRET ??= "test";
process.env.RESEND_API_KEY ??= "test";

describe.skipIf(!hasDb)("social sign-in on an existing email", async () => {
	const { auth } = await import("./auth");
	const { handleOAuthUserInfo } = await import("better-auth/oauth2");
	const { db } = await import("~/db");
	const { account, user } = await import("~/db/auth-schema");

	const run = randomUUID().slice(0, 8);
	const unverifiedId = `test-al-unverified-${run}`;
	const verifiedId = `test-al-verified-${run}`;
	const linkedId = `test-al-linked-${run}`;
	const emailOf = (id: string) => `${id}@example.com`;
	const googleIdOf = (id: string) => `google-${id}`;

	const signInWithGoogle = async (localId: string) => {
		const context = await auth.$context;
		return handleOAuthUserInfo({ context } as Parameters<typeof handleOAuthUserInfo>[0], {
			userInfo: {
				id: googleIdOf(localId),
				email: emailOf(localId),
				emailVerified: true,
				name: "Google Name",
			},
			account: { providerId: "google", accountId: googleIdOf(localId) },
			callbackURL: "/",
		});
	};
	const googleAccountsOf = (localId: string) =>
		db
			.select({ id: account.id })
			.from(account)
			.where(and(eq(account.userId, localId), eq(account.providerId, "google")));

	beforeAll(async () => {
		const now = new Date();
		for (const [id, emailVerified] of [
			[unverifiedId, false],
			[verifiedId, true],
			[linkedId, false],
		] as const) {
			await db.insert(user).values({
				id,
				name: "Local Name",
				email: emailOf(id),
				emailVerified,
				createdAt: now,
				updatedAt: now,
			});
			await db.insert(account).values({
				id: `cred-${id}`,
				accountId: id,
				providerId: "credential",
				userId: id,
				password: "not-a-real-hash",
				createdAt: now,
				updatedAt: now,
			});
		}
		await db.insert(account).values({
			id: `google-acc-${linkedId}`,
			accountId: googleIdOf(linkedId),
			providerId: "google",
			userId: linkedId,
			createdAt: now,
			updatedAt: now,
		});
	});

	afterAll(async () => {
		await db.delete(user).where(inArray(user.id, [unverifiedId, verifiedId, linkedId]));
	});

	test("does not attach itself to a password account whose email was never verified", async () => {
		const result = await signInWithGoogle(unverifiedId);
		expect(result).toMatchObject({ error: "account not linked", data: null });
		expect(await googleAccountsOf(unverifiedId)).toHaveLength(0);
		const [local] = await db.select().from(user).where(eq(user.id, unverifiedId));
		expect(local.emailVerified).toBe(false);
	});

	test("links to a verified password account and signs it in", async () => {
		const result = await signInWithGoogle(verifiedId);
		expect(result.error).toBeNull();
		expect(result.data?.user.id).toBe(verifiedId);
		expect(await googleAccountsOf(verifiedId)).toHaveLength(1);
	});

	test("an account linked before keeps signing in", async () => {
		const result = await signInWithGoogle(linkedId);
		expect(result.error).toBeNull();
		expect(result.data?.user.id).toBe(linkedId);
		expect(await googleAccountsOf(linkedId)).toHaveLength(1);
	});
});
