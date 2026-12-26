// @vitest-environment node
//
// A list shared before its storage books' file hashes were read, against a real Postgres database.
// Skipped when DATABASE_URL is unset.
import { randomUUID } from "node:crypto";
import { collectionShareMatcher, type SyncBook, type SyncPayload } from "@lesefluss/core";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialCollectionShare, socialHandle, socialShareConsent, syncBooks } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";
import {
	readCollectionShare,
	respondToCollectionShare,
	shareCollection,
} from "./collection-shares";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const SHA = "c".repeat(64);
const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1,page-books:v1" };

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("a list shared before its books were hashed (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const sender = `test-cwait-a-${run}`;
	const friend = `test-cwait-b-${run}`;
	const now = new Date();
	const bookId = run;

	async function pushBook(book: Partial<SyncBook>) {
		const payload = {
			books: [
				{
					bookId,
					title: "Issue 1",
					author: null,
					fileSize: 0,
					wordCount: 200_000,
					wordPosition: 0,
					content: "",
					deleted: false,
					positionUnit: "page",
					originalFormat: "cbz",
					updatedAt: 1_000,
					...book,
				},
			],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		} as unknown as SyncPayload;
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...APP },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: sender } },
		});
		expect(res.ok).toBe(true);
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(
				[sender, friend].map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })),
			);
		await claimHandle(sender, `wa_${run}`, "wa");
		await claimHandle(friend, `wb_${run}`, "wb");
		await db.transaction((tx) => createFriendship(tx, sender, friend, now));
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(syncBooks).where(eq(syncBooks.userId, sender));
		await db.delete(socialShareConsent).where(eq(socialShareConsent.userId, sender));
		await db.delete(socialHandle).where(inArray(socialHandle.userId, [sender, friend]));
		await db.delete(user).where(inArray(user.id, [sender, friend]));
	});

	test("a place sent without a hash is keyed once its book's hash syncs through the sync route, in the list and the applied copy", async () => {
		const { shareId, version } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col-${run}`,
			name: "Runaways",
			entries: [
				{ title: "Issue 1", number: 1, bookId },
				{ title: "Issue 2", number: 2 },
			],
			confirmRights: true,
		});
		await respondToCollectionShare(friend, {
			shareId,
			action: "accept",
			version,
			copyCollectionId: `copy-${run}`,
		});
		const before = await readCollectionShare(friend, shareId);
		expect(before.entries.map((e) => e.matchKey)).toEqual([null, null]);
		expect(JSON.stringify(before)).not.toContain(bookId);

		// Not hashed yet: nothing to key.
		await pushBook({ sourceSha256: null });
		expect((await readCollectionShare(friend, shareId)).entries[0]?.matchKey).toBeNull();

		const shareRow = async () =>
			(
				await db.select().from(socialCollectionShare).where(eq(socialCollectionShare.id, shareId))
			)[0];
		const updatedBefore = (await shareRow())?.updatedAt.getTime();
		await pushBook({ sourceSha256: SHA, updatedAt: 2_000 });

		const after = await readCollectionShare(friend, shareId);
		const digest = await collectionShareMatcher(after.key);
		expect(after.version).toBe(version);
		expect(after.entries.map((e) => e.matchKey)).toEqual([await digest(SHA), null]);
		const row = await shareRow();
		expect(row?.appliedList?.entries[0]?.matchKey).toBe(await digest(SHA));
		expect(JSON.stringify(row?.entries)).not.toContain("waitingBookId");
		// A keyed place is no share the sender sent: her daily limit counts by updatedAt.
		expect(row?.updatedAt.getTime()).toBe(updatedBefore);
	});

	test("a share withdrawn while its place is being keyed stays withdrawn", async () => {
		const otherBook = randomUUID().slice(0, 8);
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col2-${run}`,
			name: "Saga",
			entries: [{ title: "Saga 1", number: 1, bookId: otherBook }],
			confirmRights: true,
		});
		await pushBook({ bookId: otherBook, sourceSha256: null });

		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let locked = () => {};
		const isLocked = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const withdrawing = db.transaction(async (tx) => {
			await tx
				.update(socialCollectionShare)
				.set({ status: "revoked", entries: null })
				.where(eq(socialCollectionShare.id, shareId));
			locked();
			await held;
		});
		await isLocked;
		const pushing = pushBook({ bookId: otherBook, sourceSha256: SHA, updatedAt: 2_000 });
		await vi.waitFor(async () => {
			const waiters = await db.execute(
				sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
			);
			expect(waiters.rows.length).toBeGreaterThan(0);
		});
		release();
		await withdrawing;
		await pushing;

		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		expect(row?.status).toBe("revoked");
		expect(row?.entries).toBeNull();
	});
});
